import { BRAND } from '../shared/brand.ts';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Page } from 'puppeteer-core';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { createServer } from '../server/index.ts';
import { computeOrbOffset, type OrbRect } from '../web/src/components/voice/orbPlacement.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');


const rect = (left: number, top: number, width: number, height: number): OrbRect => ({
  left, top, right: left + width, bottom: top + height,
});

describe('OpenSkydive compact orb default placement', () => {
  it('stays at the default dock when nothing is underneath', () => {
    assert.deepEqual(
      computeOrbOffset({ base: rect(1386, 810, 38, 38), obstacles: [rect(0, 0, 200, 40)] }),
      { dx: 0, dy: 0 },
    );
  });

  it('steps out of a side panel instead of sliding up over its content', () => {
    // 1440x920 canvas with the Agent panel open: composer box and its textarea under the dock.
    const composer = rect(1107, 815, 314, 85);
    const textarea = rect(1118, 820, 290, 40);
    const separator = rect(1088, 116, 6, 796);
    const offset = computeOrbOffset({ base: rect(1386, 810, 38, 38), obstacles: [composer, textarea, separator] });
    assert.equal(offset.dy, 0);
    assert.ok(1386 - offset.dx + 38 + 8 <= separator.left, `orb should clear the panel (dx=${offset.dx})`);
  });

  it('moves up when the whole bottom row is taken', () => {
    const bar = rect(0, 790, 1440, 110);
    const offset = computeOrbOffset({ base: rect(1386, 810, 38, 38), obstacles: [bar] });
    assert.equal(offset.dx, 0);
    assert.ok(810 - offset.dy + 38 + 8 <= bar.top);
  });

  describe('in the built app (headless Chrome)', () => {
    const tempDirs: string[] = [];
    after(async () => {
      await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined)));
    });

    it('never covers the Agent composer or other controls across pages and window sizes', async (t) => {
      const chromePath = resolveChromeBinary();
      if (!existsSync(path.join(WEB_DIST_DIR, 'index.html')) || !chromePath) {
        t.skip('Requires built web/dist and local Chrome binary');
        return;
      }
      const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'opentv-orb-placement-'));
      tempDirs.push(tmpRoot);
      const handle = await createServer({
        port: 0,
        host: '127.0.0.1',
        projectsDir: path.join(tmpRoot, 'projects'),
        configPath: path.join(tmpRoot, 'config.json'),
        templatesPath: path.join(tmpRoot, 'templates.json'),
        webDistDir: WEB_DIST_DIR,
        enableWatcher: false,
        tracking: { spmA: null },
      });
      let browser: Awaited<ReturnType<typeof launchBrowser>> | null = null;
      t.after(async () => {
        await browser?.close().catch(() => undefined);
        await handle.close().catch(() => undefined);
      });
      const { project } = await handle.store.createProject({ name: 'Orb Placement' });
      const { url } = await handle.listen(0, '127.0.0.1');
      browser = await launchBrowser(t, {
        executablePath: chromePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
      });
      const page = await browser.newPage();
      const pageErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));
      const session = await page.createCDPSession();
      const storageId = { securityOrigin: new URL(url).origin, isLocalStorage: true };
      await session.send('DOMStorage.enable');
      await page.goto(url);
      await session.send('DOMStorage.setDOMStorageItem', { storageId, key: 'opentv.locale', value: 'zh-CN' });
      const savedPosition = async () => {
        const { entries } = await session.send('DOMStorage.getDOMStorageItems', { storageId });
        return entries.find(([key]) => key === 'otv_openskydive_pos')?.[1];
      };

      // Wait until the orb has settled and report any control it overlaps.
      const overlaps = async (ctx: string) => {
        await page.waitForSelector('.otv-sk-mini-orb', { timeout: 20_000 });
        let last = '';
        let stable = 0;
        for (let i = 0; i < 40 && stable < 3; i++) {
          await new Promise((r) => setTimeout(r, 150));
          const now = await page.$eval('.otv-sk-mini-orb', (el) => JSON.stringify(el.getBoundingClientRect()));
          stable = now === last ? stable + 1 : 0;
          last = now;
        }
        return page.evaluate((ctx) => {
          const orb = document.querySelector('.otv-sk-mini-orb')!;
          const hud = orb.closest('[data-testid="voice-companion-hud"]')!;
          const o = orb.getBoundingClientRect();
          const found: string[] = [];
          const sel = 'textarea, input, select, button, a[href], [contenteditable="true"], [role="button"], ' +
            '[role="textbox"], [role="separator"], [role="scrollbar"], .otv-agent-composer-box';
          // Content inside a scrolling list or gallery moves under the orb by design; only fixed chrome counts.
          const scrolls = (el: Element) => {
            const s = getComputedStyle(el);
            return (/(auto|scroll|overlay)/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 1) ||
              (/(auto|scroll|overlay)/.test(s.overflowX) && el.scrollWidth > el.clientWidth + 1);
          };
          const inScroller = (el: Element) => {
            for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) return true;
            return false;
          };
          for (const el of document.querySelectorAll(sel)) {
            if (hud.contains(el) || el.closest('.react-flow__viewport') || inScroller(el)) continue;
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
            if (o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top) {
              found.push(`${ctx}: ${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}`);
            }
          }
          const inside = o.left >= 0 && o.top >= 0 && o.right <= innerWidth && o.bottom <= innerHeight;
          if (!inside) found.push(`${ctx}: orb left the viewport`);
          return found;
        }, ctx);
      };
      const panel = `aside[aria-label="${BRAND.displayName} Agent"]`;
      const textarea = panel + ' textarea';
      const composerVisible = (p: Page) =>
        p.evaluate(selector => Boolean(document.querySelector(selector)?.getBoundingClientRect().width), textarea);

      const sizes = [[1280, 800], [1440, 920], [1920, 1080]] as const;
      for (const [width, height] of sizes) {
        await page.setViewport({ width, height });
        await page.goto(`${url}/projects/${project.id}/canvas`, { waitUntil: 'domcontentloaded' });
        await page.waitForSelector(textarea, { timeout: 20_000 });
        assert.ok(await composerVisible(page));
        assert.deepEqual(await overlaps(`canvas+agent ${width}x${height}`), []);
      }

      // Live window resizes without a reload.
      for (const [width, height] of [[1920, 1080], [1280, 800], [1440, 920]] as const) {
        await page.setViewport({ width, height });
        assert.deepEqual(await overlaps(`resized canvas+agent ${width}x${height}`), []);
      }

      // Collapsing the Agent panel frees the corner again.
      await page.click(panel + ' [aria-label="收起对话面板"]');
      await page.waitForFunction(
        selector => !document.querySelector(selector)?.getBoundingClientRect().width,
        { timeout: 5_000 }, textarea,
      );
      assert.deepEqual(await overlaps('canvas, agent collapsed'), []);

      for (const route of ['/', '/settings']) {
        for (const [width, height] of sizes) {
          await page.setViewport({ width, height });
          await page.goto(`${url}${route}`, { waitUntil: 'domcontentloaded' });
          assert.deepEqual(await overlaps(`${route} ${width}x${height}`), []);
        }
      }

      // A dragged position is still remembered and not auto-adjusted.
      await page.setViewport({ width: 1440, height: 920 });
      await page.goto(`${url}/projects/${project.id}/canvas`, { waitUntil: 'domcontentloaded' });
      await overlaps('before drag');
      const start = await page.$eval('.otv-sk-mini-orb', (el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(start.x - 200, start.y - 300, { steps: 8 });
      await page.mouse.up();
      const saved = await savedPosition();
      assert.ok(saved, 'drag should persist the position');
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('.otv-vc-root.is-custom-pos .otv-sk-mini-orb', { timeout: 20_000 });
      assert.deepEqual(await savedPosition(), saved);
      assert.equal(await page.$eval('.otv-vc-root', (el) => el.getAttribute('data-orb-offset')), null);

      assert.deepEqual(pageErrors, []);
    });
  });
});
