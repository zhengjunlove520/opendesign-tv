import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Page } from 'puppeteer-core';
import { createServer } from '../server/index.ts';
import { resolveChromeBinary } from './helpers/browser.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

function rectsOverlap(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return false;
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function insideViewport(rect: Rect | null, viewport: { width: number; height: number }): boolean {
  if (!rect) return false;
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.left >= 0 &&
    rect.top >= 0 &&
    rect.right <= viewport.width &&
    rect.bottom <= viewport.height
  );
}

describe('OPEND-7504 Pricing & HomeShell toast safe-zone positioning', () => {
  it('defines bottom-right HomeShell toast rules without disturbing Canvas, Settings, or Featured', async () => {
    const [toastCss, homeToastCss, settingsCss] = await Promise.all([
      readFile(path.join(REPO_ROOT, 'web/src/styles/toast.css'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'web/src/components/home/home-toast.css'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'web/src/components/settings/settings-center.css'), 'utf8'),
    ]);

    const homeShellSelector =
      '.otv-app:has(.otv-home-shell):not(:has(.otv-sc)):not(:has(.otv-featured-page-header)) > .otv-toast-stack';
    const homeShellIdx = homeToastCss.indexOf(homeShellSelector);
    assert.ok(homeShellIdx >= 0, 'home-toast.css must define HomeShell toast safe-zone positioning rule');

    const homeShellBlock = homeToastCss.slice(homeShellIdx, homeShellIdx + 1350);
    assert.match(homeShellBlock, /top:\s*auto;/);
    assert.match(homeShellBlock, /left:\s*auto;/);
    assert.match(homeShellBlock, /right:\s*calc\(var\(--od-space-48\)\s*\+\s*var\(--od-space-16\)\);/);
    assert.match(homeShellBlock, /bottom:\s*var\(--od-space-12\);/);
    assert.match(homeShellBlock, /transform:\s*none;/);
    assert.match(homeShellBlock, /align-items:\s*flex-end;/);
    assert.match(homeShellBlock, /:has\(\.adp-dock\)/);
    assert.match(homeShellBlock, /:has\(\.otv-login-notice\)/);
    assert.match(homeShellBlock, /:has\(\.otv-vc-root:not\(\.is-custom-pos\)\s+\.otv-sk-pill\)/);
    assert.match(homeShellBlock, /@media\s*\(max-width:\s*640px\)/);

    assert.ok(
      toastCss.includes('.otv-workspace:has(.otv-canvas-stage) ~ .otv-toast-stack'),
      'Canvas toast anchor rule must stay intact',
    );
    assert.ok(
      homeToastCss.includes('.otv-app:has(.otv-featured-page-header):not(:has(.otv-sc)) > .otv-toast-stack'),
      'Featured templates toast rule must stay intact in lazy home-toast.css',
    );
    assert.ok(
      settingsCss.includes('.otv-app:has(.otv-sc) > .otv-toast-stack'),
      'Settings center toast rule must stay intact',
    );
  });

  const tempDirs: string[] = [];
  after(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it('keeps error and stacked toasts in the safe zone across /pricing, /usage, narrow viewports, and preserves /featured, /settings, and /canvas', async (t) => {
    const chromePath = resolveChromeBinary();
    if (!chromePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      t.skip('Requires local Chrome and npm run build');
      return;
    }

    const home = await mkdtemp(path.join(os.tmpdir(), 'opentv-opend-7504-'));
    tempDirs.push(home);

    const fixture = manageOpenDesignFixture(t, home);
    fixture.setEnvironment({
      HOME: home,
      USERPROFILE: home,
      AMR_HOME: home,
      LOCALAPPDATA: home,
      XDG_DATA_HOME: home,
      PATH: '/usr/bin:/bin',
      OPENTV_VELA_BIN: path.join(home, 'no-vela'),
      OPENTV_TELEMETRY: '0',
    });

    const profile = { controlKey: 'mock-key', user: { id: 'owner', name: 'Test User' } };
    await writeFile(path.join(home, 'config.json'), JSON.stringify({ profiles: { prod: profile } }));

    const personalWorkspace = {
      workspaceId: 'ws_personal',
      activeWorkspaceId: 'ws_personal',
      workspaceName: 'Personal workspace',
      lifecycleState: 'active',
      permissions: { canManageBilling: true, canRecharge: true },
      workspaceMemberId: 'owner',
      role: 'owner',
      workspaceType: 'personal',
      isDefault: true,
    };
    const teamWorkspace = {
      workspaceId: 'ws_team',
      activeWorkspaceId: 'ws_team',
      workspaceName: 'Studio Team',
      lifecycleState: 'active',
      permissions: { canManageBilling: true, canRecharge: true },
      workspaceMemberId: 'owner',
      role: 'owner',
      workspaceType: 'team',
      isDefault: false,
    };
    let activeWorkspace = personalWorkspace;

    const nativeFetch = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const req = new Request(input, init);
      const url = new URL(req.url);
      if (url.hostname === '127.0.0.1') return nativeFetch(req);
      if (url.hostname !== 'amr-api.open-design.ai') return new Response(null, { status: 404 });
      if (url.pathname === '/api/v1/workspaces') {
        return Response.json({ items: [personalWorkspace, teamWorkspace] });
      }
      if (url.pathname.endsWith('/current')) {
        return Response.json(activeWorkspace);
      }
      const snapshotMatch = /^\/api\/v1\/workspaces\/([^/]+)\/billing\/snapshot$/.exec(url.pathname);
      if (snapshotMatch) {
        const requestedId = decodeURIComponent(snapshotMatch[1]!);
        const ws = requestedId === teamWorkspace.workspaceId ? teamWorkspace : personalWorkspace;
        return Response.json({
          ...ws,
          activeWorkspaceId: ws.workspaceId,
          firstRechargeMaxUsd: 3000,
          wallet: { balanceUsd: ws.workspaceId === teamWorkspace.workspaceId ? '120' : '90' },
          apiWallet: { enabled: true, balanceUsd: '20' },
          plan: { tier: 'plus' },
          permissions: { canRecharge: true },
        });
      }
      if (url.pathname.endsWith('/auth/intents')) {
        return new Response(null, { status: 503 });
      }
      return new Response(null, { status: 404 });
    });

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(home, 'projects'),
      configPath: path.join(home, 'tv.json'),
      templatesPath: path.join(home, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      prismCatalog: { env: 'off' },
      enableWatcher: false,
      writeRuntimeState: false,
      tracking: { spmA: null },
    });
    fixture.trackStudio(handle);
    const { project, canvas } = await handle.store.createProject({ name: 'Toast Regression Project' });
    const { url } = await handle.listen(0, '127.0.0.1');

    const browser = await fixture.launchBrowser({
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
    });

    const measurePricingGeometry = async (page: Page) =>
      page.evaluate(() => {
        const rect = (sel: string): Rect | null => {
          const el = document.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) return null;
          return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
        };
        const stackEl = document.querySelector<HTMLElement>('.otv-toast-stack');
        const toastEls = Array.from(document.querySelectorAll<HTMLElement>('.otv-toast'));
        const packEls = Array.from(document.querySelectorAll<HTMLElement>('.tv-packs article'));
        return {
          theme: document.documentElement.dataset.theme ?? '',
          viewport: { width: window.innerWidth, height: window.innerHeight },
          stackRect: rect('.otv-toast-stack'),
          stackOverflowX: stackEl ? stackEl.scrollWidth > stackEl.clientWidth + 1 : false,
          toasts: toastEls.map((el) => {
            const r = el.getBoundingClientRect();
            return {
              text: el.textContent?.trim() ?? '',
              variant: el.getAttribute('data-variant') ?? '',
              rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
            };
          }),
          packRects: packEls.map((el) => {
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          }),
          bannerRect: rect('.otv-announcement'),
          row1Rect: rect('.otv-row1'),
          titleRect: rect('.tv-title'),
          walletRect: rect('.tv-wallet'),
          helpFabRect: rect('.otv-home-help-fab'),
          orbRect:
            rect('[data-testid="voice-companion-hud"] .otv-sk-mini-orb') ??
            rect('[data-testid="voice-companion-hud"]'),
        };
      });

    const triggerImportError = async (page: Page, count: number) => {
      await page.evaluate(() => {
        const app = document.querySelector('.otv-app')!;
        const dt = new DataTransfer();
        dt.items.add(new File(['not-a-valid-zip'], 'broken.opendesign-tv.zip', { type: 'application/zip' }));
        app.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      });
      await page.waitForFunction(n => document.querySelectorAll('.otv-toast').length === n, { timeout: 8_000 }, count);
    };

    for (const theme of ['dark', 'light'] as const) {
      const context = await browser.createBrowserContext();
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.setDefaultTimeout(10_000);
      page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));

      let imports = 0;
      const onRequest = (req: Parameters<Parameters<Page['on']>[1]>[0]) => {
        const request = req as { url(): string; continue(): Promise<void>; abort(reason?: 'failed'): Promise<void> };
        // Identical errors are deduplicated. Combine a broken archive and a network failure.
        if (new URL(request.url()).pathname === '/api/projects/import' && ++imports === 2) {
          return void request.abort('failed');
        }
        const action =
          request.url().startsWith(url) || request.url().startsWith('data:')
            ? request.continue()
            : request.abort();
        // fail-open: ignore late network interception promises rejected during navigation or page teardown.
        void action.catch(() => undefined);
      };

      try {
        await page.setRequestInterception(true);
        page.on('request', onRequest);
        await page.evaluateOnNewDocument(() => {
          Object.assign(window, {
            __OPENTV_DESKTOP__: {
              platform: 'darwin',
              openExternal: async () => ({ ok: true }),
            },
          });
        });

        // 1. /pricing at 1280x800: checkout errors stay with the selected amount
        await page.setViewport({ width: 1280, height: 800 });
        await page.goto(`${url}/pricing?lang=en&theme=${theme}`, { waitUntil: 'networkidle2' });
        await page.waitForSelector('.tv-packs .tv-pay:not(:disabled)', { visible: true });
        await page.waitForSelector('.otv-sk-mini-orb', { visible: true });
        await page.click('.tv-packs .tv-pay');
        const inline = '.tv-packs article:first-child .tv-checkout-error';
        await page.waitForSelector(inline, { visible: true });
        assert.match(await page.$eval(inline, el => el.textContent), /Top-up is temporarily unavailable/);
        assert.equal(await page.$('.otv-toast'), null);
        await page.click(inline + ' button');
        await page.waitForSelector(inline, { hidden: true });

        // Import failures still use the shared HomeShell toast stack.
        await triggerImportError(page, 1);

        const single = await measurePricingGeometry(page);
        assert.equal(single.theme, theme);
        assert.equal(single.toasts.length, 1, `${theme}: expected 1 error toast`);
        assert.equal(single.toasts[0]!.variant, 'error');
        assert.ok(single.toasts[0]!.text.trim());
        assert.ok(insideViewport(single.stackRect, single.viewport), `${theme}: toast stack clipped outside viewport`);
        assert.ok(insideViewport(single.toasts[0]!.rect, single.viewport), `${theme}: error toast clipped outside viewport`);
        assert.equal(single.stackOverflowX, false, `${theme}: toast stack must not overflow horizontally`);
        assert.ok(single.stackRect!.top > single.viewport.height * 0.5, `${theme}: toast must stay in bottom half`);
        assert.ok(single.stackRect!.left > single.viewport.width * 0.5, `${theme}: toast must stay in bottom-right safe zone`);

        for (const [idx, packRect] of single.packRects.entries()) {
          assert.equal(
            rectsOverlap(single.stackRect, packRect),
            false,
            `${theme}: toast stack overlaps pricing tier card #${idx}`,
          );
          assert.equal(
            rectsOverlap(single.toasts[0]!.rect, packRect),
            false,
            `${theme}: error toast overlaps pricing tier card #${idx}`,
          );
        }
        assert.equal(rectsOverlap(single.stackRect, single.bannerRect), false, `${theme}: toast overlaps announcement banner`);
        assert.equal(rectsOverlap(single.stackRect, single.row1Rect), false, `${theme}: toast overlaps top bar`);
        assert.equal(rectsOverlap(single.stackRect, single.titleRect), false, `${theme}: toast overlaps pricing title`);
        assert.equal(rectsOverlap(single.stackRect, single.walletRect), false, `${theme}: toast overlaps wallet action bar`);
        assert.equal(rectsOverlap(single.stackRect, single.helpFabRect), false, `${theme}: toast overlaps help FAB`);
        assert.equal(rectsOverlap(single.stackRect, single.orbRect), false, `${theme}: toast overlaps OpenSkydive orb`);

        // 2. Multi-toast stacking on /pricing at 1280x800
        await triggerImportError(page, 2);
        const stacked = await measurePricingGeometry(page);
        assert.equal(stacked.toasts.length, 2, `${theme}: expected 2 stacked toasts`);
        assert.ok(insideViewport(stacked.stackRect, stacked.viewport), `${theme}: stacked toasts clipped`);
        assert.equal(stacked.stackOverflowX, false, `${theme}: stacked toasts overflow horizontally`);
        assert.equal(rectsOverlap(stacked.toasts[0]!.rect, stacked.toasts[1]!.rect), false, `${theme}: stacked toasts overlap each other`);
        for (const [idx, packRect] of stacked.packRects.entries()) {
          assert.equal(
            rectsOverlap(stacked.stackRect, packRect),
            false,
            `${theme}: stacked toast overlaps pricing tier card #${idx}`,
          );
        }
        assert.equal(rectsOverlap(stacked.stackRect, stacked.helpFabRect), false, `${theme}: stacked toast overlaps help FAB`);
        assert.equal(rectsOverlap(stacked.stackRect, stacked.orbRect), false, `${theme}: stacked toast overlaps OpenSkydive orb`);
        assert.equal(rectsOverlap(stacked.stackRect, stacked.titleRect), false, `${theme}: stacked toast overlaps pricing title`);

        // 2b. Expanding OpenSkydive pill shifts toasts left so pill & toasts never collide
        if (theme === 'dark') {
          await page.click('.otv-sk-mini-orb');
          await page.waitForSelector('.otv-sk-pill', { visible: true });
          const expandedMetrics = await page.evaluate(() => {
            const rect = (sel: string): Rect | null => {
              const el = document.querySelector(sel);
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
            };
            return {
              viewport: { width: window.innerWidth, height: window.innerHeight },
              stackRect: rect('.otv-toast-stack'),
              pillRect: rect('.otv-sk-pill'),
              helpFabRect: rect('.otv-home-help-fab'),
            };
          });
          assert.ok(expandedMetrics.pillRect, 'expanded OpenSkydive pill must be rendered');
          assert.ok(insideViewport(expandedMetrics.stackRect, expandedMetrics.viewport), 'shifted toast clipped');
          assert.equal(
            rectsOverlap(expandedMetrics.stackRect, expandedMetrics.pillRect),
            false,
            'toast stack must shift clear of expanded OpenSkydive pill',
          );
          assert.equal(
            rectsOverlap(expandedMetrics.stackRect, expandedMetrics.helpFabRect),
            false,
            'shifted toast stack must remain clear of help FAB',
          );
          // Re-collapse OpenSkydive pill back to mini orb for subsequent narrow-screen checks
          await page.click('.otv-sk-pill-main');
          await page.waitForSelector('[aria-label="Collapse OpenSkydive"]', { visible: true });
          await page.click('[aria-label="Collapse OpenSkydive"]');
          await page.waitForSelector('.otv-sk-mini-orb', { visible: true });
        }

        // 3. Narrow/mobile viewport (390x844) on /pricing: clear of help FAB, orb, top chrome, zero clipping
        await page.setViewport({ width: 390, height: 844 });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const narrow = await measurePricingGeometry(page);
        assert.ok(insideViewport(narrow.stackRect, narrow.viewport), `${theme} 390x844: toast stack clipped`);
        for (const toast of narrow.toasts) {
          assert.ok(insideViewport(toast.rect, narrow.viewport), `${theme} 390x844: toast clipped`);
        }
        assert.equal(narrow.stackOverflowX, false, `${theme} 390x844: toast stack horizontal overflow`);
        assert.equal(rectsOverlap(narrow.stackRect, narrow.bannerRect), false, `${theme} 390x844: toast overlaps banner`);
        assert.equal(rectsOverlap(narrow.stackRect, narrow.row1Rect), false, `${theme} 390x844: toast overlaps top bar`);
        assert.equal(rectsOverlap(narrow.stackRect, narrow.titleRect), false, `${theme} 390x844: toast overlaps title`);
        assert.equal(rectsOverlap(narrow.stackRect, narrow.helpFabRect), false, `${theme} 390x844: toast overlaps help FAB`);
        assert.equal(rectsOverlap(narrow.stackRect, narrow.orbRect), false, `${theme} 390x844: toast overlaps OpenSkydive orb`);

        // Dismiss existing toasts before navigating to adjacent /usage page
        await page.setViewport({ width: 1280, height: 800 });
        await page.evaluate(() => {
          document.querySelectorAll<HTMLButtonElement>('.otv-toast [data-slot="alert-close"]').forEach((btn) => btn.click());
        });
        await page.waitForFunction(() => document.querySelectorAll('.otv-toast').length === 0, { timeout: 5_000 });

        // 4. Adjacent HomeShell page (/usage): workspace switch toast uses same bottom-right safe zone
        const nextWorkspace = theme === 'dark' ? teamWorkspace : personalWorkspace;
        await page.goto(`${url}/usage?lang=en&theme=${theme}`, { waitUntil: 'networkidle2' });
        await page.waitForSelector('[data-testid="usage-workspace-select"]', { visible: true });
        await page.waitForSelector('.otv-sk-mini-orb', { visible: true });
        await page.click('[data-testid="usage-workspace-select"]');
        await page.waitForSelector(`[data-testid="usage-workspace-select-option-${nextWorkspace.workspaceId}"]`, { visible: true });
        activeWorkspace = nextWorkspace;
        await page.click(`[data-testid="usage-workspace-select-option-${nextWorkspace.workspaceId}"]`);
        await page.waitForSelector('.otv-toast[data-variant="success"]', { visible: true });

        const usageMetrics = await page.evaluate(() => {
          const rect = (sel: string): Rect | null => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          return {
            viewport: { width: window.innerWidth, height: window.innerHeight },
            stackRect: rect('.otv-toast-stack'),
            toastRect: rect('.otv-toast[data-variant="success"]'),
            headerRect: rect('[data-testid="usage-page-header"]'),
            billingCardRect: rect('[data-testid="usage-cloud-billing-card"]'),
            row1Rect: rect('.otv-row1'),
            helpFabRect: rect('.otv-home-help-fab'),
            orbRect: rect('[data-testid="voice-companion-hud"] .otv-sk-mini-orb'),
          };
        });
        assert.ok(usageMetrics.orbRect, `${theme} /usage: OpenSkydive orb must be mounted before overlap check`);
        assert.ok(usageMetrics.helpFabRect, `${theme} /usage: help FAB must be mounted before overlap check`);
        assert.ok(insideViewport(usageMetrics.stackRect, usageMetrics.viewport), `${theme} /usage: toast clipped`);
        assert.ok(usageMetrics.stackRect!.left > usageMetrics.viewport.width * 0.5, `${theme} /usage: bottom-right safe zone`);
        assert.ok(usageMetrics.stackRect!.top > usageMetrics.viewport.height * 0.5, `${theme} /usage: bottom-right safe zone`);
        assert.equal(rectsOverlap(usageMetrics.stackRect, usageMetrics.headerRect), false, `${theme} /usage: overlaps header`);
        assert.equal(rectsOverlap(usageMetrics.stackRect, usageMetrics.billingCardRect), false, `${theme} /usage: overlaps billing card`);
        assert.equal(rectsOverlap(usageMetrics.stackRect, usageMetrics.row1Rect), false, `${theme} /usage: overlaps top bar`);
        assert.equal(rectsOverlap(usageMetrics.stackRect, usageMetrics.helpFabRect), false, `${theme} /usage: overlaps help FAB`);
        assert.equal(rectsOverlap(usageMetrics.stackRect, usageMetrics.orbRect), false, `${theme} /usage: overlaps orb`);

        // 5. Non-regression check once (dark theme): /featured, /settings/providers, and /canvas keep their established placements
        if (theme === 'dark') {
          await page.goto(`${url}/featured?lang=en&theme=${theme}`, { waitUntil: 'networkidle2' });
          await page.waitForSelector('[data-testid="featured-refresh-btn"]', { visible: true });
          await page.click('[data-testid="featured-refresh-btn"]');
          await page.waitForSelector('.otv-toast', { visible: true });
          const featured = await page.evaluate(() => {
            const r = document.querySelector('.otv-toast-stack')!.getBoundingClientRect();
            const header = document.querySelector('.otv-featured-page-header')!.getBoundingClientRect();
            const fab = document.querySelector('.otv-home-help-fab')!.getBoundingClientRect();
            return {
              centerOffset: Math.abs((r.left + r.right) / 2 - window.innerWidth / 2),
              top: r.top,
              bottom: r.bottom,
              viewportH: window.innerHeight,
              overlapsHeader: r.left < header.right && r.right > header.left && r.top < header.bottom && r.bottom > header.top,
              overlapsFab: r.left < fab.right && r.right > fab.left && r.top < fab.bottom && r.bottom > fab.top,
            };
          });
          assert.ok(featured.centerOffset <= 2, `Featured toast should stay horizontally centered (offset=${featured.centerOffset})`);
          assert.ok(featured.top > featured.viewportH * 0.5, 'Featured toast should stay anchored at bottom');
          assert.equal(featured.overlapsHeader, false);
          assert.equal(featured.overlapsFab, false);

          await page.goto(`${url}/settings/providers?lang=en&theme=${theme}`, { waitUntil: 'networkidle2' });
          await page.waitForSelector('.otv-sc', { visible: true });
          const settingsPos = await page.evaluate(() => {
            const stack = document.createElement('div');
            stack.className = 'otv-toast-stack';
            document.querySelector('.otv-app')!.append(stack);
            const cs = getComputedStyle(stack);
            const result = { top: cs.top, left: cs.left, right: cs.right, bottom: cs.bottom };
            stack.remove();
            return result;
          });
          assert.equal(settingsPos.right, '24px', 'Settings toast stack must keep right: 24px');
          assert.equal(settingsPos.bottom, '20px', 'Settings toast stack must keep bottom: 20px');

          await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}?lang=en&theme=${theme}`, { waitUntil: 'networkidle2' });
          await page.waitForSelector('.otv-canvas-stage', { visible: true });
          await page.click('[data-testid="rail-sculta-3d-btn"]');
          await page.waitForSelector('.otv-toast-stack > .otv-toast', { visible: true });
          const canvasPos = await page.evaluate(() => {
            const toast = document.querySelector('.otv-toast')!.getBoundingClientRect();
            const row2 = document.querySelector('.otv-row2')!.getBoundingClientRect();
            return {
              toastTop: toast.top,
              row2Bottom: row2.bottom,
              viewportH: window.innerHeight,
            };
          });
          assert.ok(canvasPos.toastTop >= canvasPos.row2Bottom + 8, 'Canvas toast must stay below .otv-row2');
          assert.ok(canvasPos.toastTop < canvasPos.viewportH * 0.4, 'Canvas toast must stay anchored at top');
        }

        assert.deepEqual(pageErrors, [], `${theme}: expected zero page errors`);
      } finally {
        page.off('request', onRequest);
        // fail-open: page may already be detached when disabling request interception during cleanup.
        await page.setRequestInterception(false).catch(() => undefined);
        await page.close();
        await context.close();
      }
    }
  });
});
