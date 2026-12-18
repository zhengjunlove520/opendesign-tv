import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './helpers/browser.ts';
import type { CanvasNode } from '../shared/types.ts';
import { createServer } from '../server/index.ts';
import { manageOpenDesignFixture } from './opendesign-fixture.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

function resolveChromePath(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((p): p is string => Boolean(p));
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

describe('Usage header & Storyboard layout regressions (OPEND-7311, OPEND-7314)', () => {
  it('keeps canonical UsageView header buttons and Storyboard overflow guards in source', async () => {
    const [usageTsx, globalCss, storyboardTsx, storyboardCss] = await Promise.all([
      readFile(path.join(REPO_ROOT, 'web', 'src', 'components', 'home', 'UsageView.tsx'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'web', 'src', 'styles', 'global.css'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'web', 'src', 'components', 'storyboard', 'StoryboardView.tsx'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'web', 'src', 'components', 'storyboard', 'storyboard-browser.css'), 'utf8'),
    ]);

    // OPEND-7311: UsageView must use canonical open-design-ui Button variants (not plain + legacy .otv-btn)
    assert.ok(usageTsx.includes('data-testid="usage-member-center-btn"'));
    assert.ok(usageTsx.includes('data-testid="usage-refresh-btn"'));
    assert.doesNotMatch(usageTsx, /variant="plain"[\s\S]{0,120}className="otv-btn(?:\s|")/);
    assert.match(globalCss, /\.otv-page-header\s*>\s*:first-child\s*\{[^}]*min-width:\s*0;/s);
    assert.match(globalCss, /\.otv-page-header-actions\s*\{[^}]*margin-left:\s*auto;/s);

    // OPEND-7314: Storyboard filter pills wrap without hidden clipping; take strip scrolls with fade cues
    assert.ok(storyboardTsx.includes('otv-sb-takes-scroll-wrap'));
    assert.ok(storyboardTsx.includes('data-overflow-left'));
    assert.ok(storyboardTsx.includes('data-overflow-right'));
    assert.match(storyboardCss, /\.otv-sb-filter-pills\s*\{[^}]*flex-wrap:\s*wrap;/s);
    assert.doesNotMatch(storyboardCss, /\.otv-sb-filter-pills::-webkit-scrollbar/);
    assert.match(storyboardCss, /\.otv-sb-takes-row\s*\{[^}]*overflow-x:\s*auto;/s);
  });

  it('aligns Usage header buttons and prevents Storyboard horizontal clipping in dark/light modes', async (t) => {
    const chromePath = resolveChromePath();
    if (!chromePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      t.skip('Requires built web/dist and local Chrome binary');
      return;
    }

    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'opentv-usage-sb-layout-'));
    // This test covers the signed-out header. Signed-in users refresh next to the balance.
    manageOpenDesignFixture(t, tmpRoot).setEnvironment({
      HOME: tmpRoot, USERPROFILE: tmpRoot, AMR_HOME: tmpRoot, LOCALAPPDATA: tmpRoot,
      XDG_DATA_HOME: tmpRoot, OPENTV_VELA_BIN: path.join(tmpRoot, 'no-vela'), OPENTV_TELEMETRY: '0',
      PATH: process.env.PATH,
    });

    const handle = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'projects'),
      configPath: path.join(tmpRoot, 'config.json'),
      templatesPath: path.join(tmpRoot, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      writeRuntimeState: false,
      tracking: { spmA: null },
    });

    let browser: Awaited<ReturnType<typeof launchBrowser>> | null = null;

    t.after(async () => {
      await browser?.close().catch(() => undefined);
      if ('closeAllConnections' in handle.server) handle.server.closeAllConnections();
      await handle.close().catch(() => undefined);
    });
    {
      const { url } = await handle.listen(0, '127.0.0.1');
      const { project, canvas } = await handle.store.createProject({
        name: '16:9 国风赛博漫剧模板',
        kind: 'comic-drama',
        aspectRatio: '16:9',
      });

      const nodes: CanvasNode[] = [];
      for (let i = 0; i < 6; i++) {
        nodes.push({
          id: `img-${i + 1}`,
          type: 'image',
          position: { x: i * 240, y: 0 },
          data: {
            label: `镜头 ${i + 1} · 角色与场景设定图`,
            nodeType: 'image',
            status: 'completed',
          },
        });
        nodes.push({
          id: `vid-${i + 1}`,
          type: 'video',
          position: { x: i * 240, y: 260 },
          data: {
            label: `#${i + 1} 朱雀门夜幕开场`,
            nodeType: 'video',
            status: 'completed',
            durationSec: 5,
            takeHistory: Array.from({ length: i === 0 ? 14 : 2 }, (_, idx) => ({
              id: `t${idx + 1}-${i}`,
              createdAt: `2026-12-16T00:${String(idx).padStart(2, '0')}:00Z`,
              prompt: '',
              status: 'completed' as const,
              outputAssets: [],
            })),
            activeTakeIndex: i === 0 ? 13 : 1,
          },
        });
        nodes.push({
          id: `aud-${i + 1}`,
          type: 'audio',
          position: { x: i * 240, y: 520 },
          data: {
            label: i === 5 ? 'BGM · 国风赛博电子配乐' : `中文男声 · 对白片段 ${i + 1}`,
            nodeType: 'audio',
            status: 'completed',
            mode: i === 5 ? 'text-to-music' : 'text-to-speech',
            audioTrackKind: i === 5 ? 'bgm' : 'voiceover',
            durationSec: 4 + i,
          },
        });
      }
      await handle.store.updateCanvas(project.id, canvas.id, { nodes });

      browser = await launchBrowser(t, {
        executablePath: chromePath,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
      });

      for (const theme of ['dark', 'light'] as const) {
        for (const locale of ['zh-CN', 'en-US'] as const) {
          const page = await browser.newPage();
          const pageErrors: string[] = [];
          page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));

          await page.evaluateOnNewDocument((loc: string) => {
            localStorage.setItem('od.opentv.v1.locale', loc);
            localStorage.setItem('opentv.locale', loc);
          }, locale);

          // ---- OPEND-7311: /usage top header actions ----
          await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
          await page.goto(`${url}/usage?theme=${theme}`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
          await page.waitForSelector('[data-testid="usage-refresh-btn"]', { visible: true, timeout: 15_000 });
          await page.evaluate(() => document.fonts.ready);

          for (const vw of [1280, 1005]) {
            await page.setViewport({ width: vw, height: 800, deviceScaleFactor: 1 });
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

            const usage = await page.evaluate(() => {
              const header = document.querySelector<HTMLElement>('[data-testid="usage-page-header"]');
              const copy = header?.querySelector<HTMLElement>('.otv-page-header-copy');
              const actions = document.querySelector<HTMLElement>('[data-testid="usage-header-actions"]');
              const memberBtn = document.querySelector<HTMLElement>('[data-testid="usage-member-center-btn"]');
              const refreshBtn = document.querySelector<HTMLElement>('[data-testid="usage-refresh-btn"]');
              if (!header || !copy || !actions || !memberBtn || !refreshBtn) return null;

              const hR = header.getBoundingClientRect();
              const cR = copy.getBoundingClientRect();
              const aR = actions.getBoundingClientRect();
              const mR = memberBtn.getBoundingClientRect();
              const rR = refreshBtn.getBoundingClientRect();
              const mCs = getComputedStyle(memberBtn);
              const rCs = getComputedStyle(refreshBtn);

              return {
                theme: document.documentElement.getAttribute('data-theme'),
                sameRow: aR.top < cR.bottom - 2 && aR.left >= cR.right - 0.5,
                alignedRight: Math.abs(hR.right - aR.right) <= 1,
                noOverlap: rR.left >= mR.right + 4,
                memberHeight: mR.height,
                refreshHeight: rR.height,
                memberPadLeft: parseFloat(mCs.paddingLeft),
                memberPadRight: parseFloat(mCs.paddingRight),
                refreshPadLeft: parseFloat(rCs.paddingLeft),
                refreshPadRight: parseFloat(rCs.paddingRight),
                memberBorderWidth: parseFloat(mCs.borderTopWidth),
                memberBorderColor: mCs.borderTopColor,
                memberBg: mCs.backgroundColor,
                refreshBg: rCs.backgroundColor,
                memberRadius: parseFloat(mCs.borderTopLeftRadius),
                refreshRadius: parseFloat(rCs.borderTopLeftRadius),
              };
            });

            const ctx = `[usage ${theme} ${locale} ${vw}px]`;
            assert.ok(usage, `${ctx}: usage header elements missing`);
            assert.equal(usage.theme, theme, `${ctx}: theme mismatch`);
            assert.ok(usage.sameRow, `${ctx}: actions wrapped under subtitle instead of staying beside header`);
            assert.ok(usage.alignedRight, `${ctx}: actions not aligned to header right edge`);
            assert.ok(usage.noOverlap, `${ctx}: member/refresh buttons overlap or lack spacing`);
            assert.ok(usage.memberHeight >= 30, `${ctx}: member button too short (${usage.memberHeight}px)`);
            assert.ok(usage.refreshHeight >= 30, `${ctx}: refresh button too short (${usage.refreshHeight}px)`);
            assert.ok(Math.abs(usage.memberHeight - usage.refreshHeight) <= 1, `${ctx}: button heights diverge`);
            assert.ok(usage.memberPadLeft >= 10 && usage.memberPadRight >= 10, `${ctx}: member button missing padding`);
            assert.ok(usage.refreshPadLeft >= 10 && usage.refreshPadRight >= 10, `${ctx}: refresh button missing padding`);
            assert.ok(usage.memberBorderWidth >= 1 && usage.memberBorderColor !== 'rgba(0, 0, 0, 0)', `${ctx}: member button missing border`);
            assert.notEqual(usage.memberBg, 'rgba(0, 0, 0, 0)', `${ctx}: member button background transparent`);
            assert.notEqual(usage.refreshBg, 'rgba(0, 0, 0, 0)', `${ctx}: refresh button background transparent`);
            assert.ok(usage.memberRadius >= 12 && usage.refreshRadius >= 12, `${ctx}: buttons missing rounded pill radius`);
          }

          // Hover transition check on 1280px
          if (locale === 'zh-CN') {
            await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
            await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
            const beforeMember = await page.$eval(
              '[data-testid="usage-member-center-btn"]',
              (el) => getComputedStyle(el).backgroundColor,
            );
            const beforeRefresh = await page.$eval(
              '[data-testid="usage-refresh-btn"]',
              (el) => getComputedStyle(el).backgroundColor,
            );
            await page.hover('[data-testid="usage-member-center-btn"]');
            await page.waitForFunction(
              (prevBg: string) => {
                const el = document.querySelector('[data-testid="usage-member-center-btn"]');
                return Boolean(el && getComputedStyle(el).backgroundColor !== prevBg);
              },
              { timeout: 3_000 },
              beforeMember,
            );
            const refreshHoverClasses = await page.$eval(
              '[data-testid="usage-refresh-btn"]',
              (el) => ({
                hover: el.classList.contains('enabled:hover:bg-(--od-chrome-active)'),
                previewHover: el.classList.contains('data-[preview-state=hover]:bg-(--od-chrome-active)'),
              }),
            );
            assert.ok(refreshHoverClasses.hover, 'refresh button missing enabled:hover active background class');
            assert.ok(refreshHoverClasses.previewHover, 'refresh button missing data-preview-state hover active background class');

            const supportsRealHover = await page.evaluate(() => window.matchMedia('(hover: hover)').matches);
            if (supportsRealHover) {
              await page.hover('[data-testid="usage-refresh-btn"]');
              await page.waitForFunction(
                (prevBg: string) => {
                  const el = document.querySelector('[data-testid="usage-refresh-btn"]');
                  return Boolean(el && getComputedStyle(el).backgroundColor !== prevBg);
                },
                { timeout: 3_000 },
                beforeRefresh,
              );
              await page.mouse.move(1, 1);
              await page.waitForFunction(
                (prevBg: string) => {
                  const el = document.querySelector('[data-testid="usage-refresh-btn"]');
                  return Boolean(el && getComputedStyle(el).backgroundColor === prevBg);
                },
                { timeout: 3_000 },
                beforeRefresh,
              );
            }

            await page.$eval('[data-testid="usage-refresh-btn"]', (el) => {
              (el as HTMLElement).dataset.previewState = 'hover';
            });
            await page.waitForFunction(
              (prevBg: string) => {
                const el = document.querySelector('[data-testid="usage-refresh-btn"]');
                return Boolean(el && getComputedStyle(el).backgroundColor !== prevBg);
              },
              { timeout: 3_000 },
              beforeRefresh,
            );
            await page.$eval('[data-testid="usage-refresh-btn"]', (el) => {
              delete (el as HTMLElement).dataset.previewState;
            });
            await page.waitForFunction(
              (prevBg: string) => {
                const el = document.querySelector('[data-testid="usage-refresh-btn"]');
                return Boolean(el && getComputedStyle(el).backgroundColor === prevBg);
              },
              { timeout: 3_000 },
              beforeRefresh,
            );
          }

          // ---- OPEND-7314: Storyboard view at 1280x800 with Agent panel open ----
          await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
          await page.goto(`${url}/projects/${project.id}/storyboard/${canvas.id}?theme=${theme}`, {
            waitUntil: 'domcontentloaded',
            timeout: 20_000,
          });
          await Promise.all([
            page.waitForSelector('.otv-sb-video-card .otv-sb-tile-hit', { visible: true, timeout: 15_000 }),
            page.waitForSelector('[data-testid="agent-panel"]', { visible: true, timeout: 15_000 }),
          ]);
          await page.evaluate(() => document.fonts.ready);
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

          const overview = await page.evaluate(() => {
            const root = document.querySelector<HTMLElement>('[data-testid="storyboard-browser"]');
            const agent = document.querySelector<HTMLElement>('[data-testid="agent-panel"]');
            if (!root) return null;
            const rootR = root.getBoundingClientRect();
            const pillsOverflow = [...root.querySelectorAll<HTMLElement>('.otv-sb-filter-pills')].some(
              (el) => el.scrollWidth > el.clientWidth + 1,
            );
            const clippedRight = [...root.querySelectorAll<HTMLElement>('.otv-sb-filter-pill, .otv-sb-audio-row, .otv-sb-tile, .otv-sb-video-card')].some(
              (el) => el.getBoundingClientRect().right > rootR.right + 1.5,
            );
            return {
              agentOpen: Boolean(agent && agent.getBoundingClientRect().width > 0),
              pillsOverflow,
              clippedRight,
            };
          });

          const sbCtx = `[storyboard ${theme} ${locale} 1280px]`;
          assert.ok(overview, `${sbCtx}: overview root missing`);
          assert.equal(overview.agentOpen, true, `${sbCtx}: Agent panel should be open`);
          assert.equal(overview.pillsOverflow, false, `${sbCtx}: overview filter pills overflowed`);
          assert.equal(overview.clippedRight, false, `${sbCtx}: overview items clipped past root right edge`);

          // Enter Master-Detail mode on 14-take video node
          await (await page.$('.otv-sb-video-card .otv-sb-tile-hit'))!.click();
          await page.waitForSelector('.otv-sb-takes-scroll-wrap', { visible: true, timeout: 5_000 });
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

          const detail = await page.evaluate(async () => {
            const header = document.querySelector<HTMLElement>('.otv-sb-detail-header');
            const titleWrap = document.querySelector<HTMLElement>('.otv-sb-detail-title-wrap');
            const takesWrap = document.querySelector<HTMLElement>('.otv-sb-takes-scroll-wrap');
            const takesRow = document.querySelector<HTMLElement>('.otv-sb-takes-row');
            const actions = document.querySelector<HTMLElement>('.otv-sb-detail-actions');
            if (!header || !titleWrap || !takesWrap || !takesRow || !actions) return null;

            const pillsOverflow = [...document.querySelectorAll<HTMLElement>('.otv-sb-filter-pills')].some(
              (el) => el.scrollWidth > el.clientWidth + 1,
            );
            const hR = header.getBoundingClientRect();
            const twR = titleWrap.getBoundingClientRect();
            const trR = takesWrap.getBoundingClientRect();
            const aR = actions.getBoundingClientRect();

            const initialOverflowLeft = takesWrap.dataset.overflowLeft ?? null;
            const lastPill = takesRow.querySelector<HTMLElement>('.otv-sb-take-pill:last-child')!;
            const lastPillR = lastPill.getBoundingClientRect();
            const lastReachable = lastPillR.left >= trR.left - 1 && lastPillR.right <= trR.right + 1;

            takesRow.scrollLeft = 0;
            takesRow.dispatchEvent(new Event('scroll'));
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

            const firstPill = takesRow.querySelector<HTMLElement>('.otv-sb-take-pill:first-child')!;
            const firstPillR = firstPill.getBoundingClientRect();
            const firstReachable = firstPillR.left >= trR.left - 1 && firstPillR.right <= trR.right + 1;
            const scrolledOverflowRight = takesWrap.dataset.overflowRight ?? null;

            return {
              pillsOverflow,
              headerOverflow: header.scrollWidth > header.clientWidth + 1,
              noCollision: trR.right <= aR.left + 0.5 && twR.right <= aR.left + 0.5,
              actionsInsideHeader: aR.right <= hR.right + 0.5,
              takesScrollable: takesRow.scrollWidth > takesRow.clientWidth + 1,
              initialOverflowLeft,
              scrolledOverflowRight,
              firstReachable,
              lastReachable,
            };
          });

          assert.ok(detail, `${sbCtx}: detail header missing`);
          assert.equal(detail.pillsOverflow, false, `${sbCtx}: rail filter pills clipped horizontally`);
          assert.equal(detail.headerOverflow, false, `${sbCtx}: detail header overflowed`);
          assert.equal(detail.noCollision, true, `${sbCtx}: takes strip collided with detail action buttons`);
          assert.equal(detail.actionsInsideHeader, true, `${sbCtx}: detail actions pushed outside header`);
          assert.equal(detail.takesScrollable, true, `${sbCtx}: 14-take strip should be horizontally scrollable`);
          assert.equal(detail.initialOverflowLeft, 'true', `${sbCtx}: expected left fade cue when scrolled to active v14`);
          assert.equal(detail.lastReachable, true, `${sbCtx}: active last take pill should be visible`);
          assert.equal(detail.firstReachable, true, `${sbCtx}: v1 take pill should be reachable after scrolling left`);
          assert.equal(detail.scrolledOverflowRight, 'true', `${sbCtx}: expected right fade cue after scrolling to v1`);
          assert.deepEqual(pageErrors, [], `${sbCtx}: expected zero uncaught page errors`);

          await page.close();
        }
      }
    }
  });
});
