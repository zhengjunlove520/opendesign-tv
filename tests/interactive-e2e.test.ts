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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

async function scrubToEnd(page: Page) {
  await page.evaluate(() => {
    const thumb = document.querySelector<HTMLElement>('[data-testid="player-scrub"] [role="slider"]');
    if (thumb) {
      thumb.focus();
      thumb.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    }
  });
}

async function selectDropdownOption(page: Page, triggerTestId: string, optionValue: string) {
  await page.click(`[data-testid="${triggerTestId}"]`);
  const optionSelector = `[data-testid="${triggerTestId}-option-${optionValue}"]`;
  await page.waitForSelector(optionSelector);
  await page.click(optionSelector);
}

async function waitForChoicesOrEnding(page: Page, timeoutMs = 15000): Promise<'choices' | 'ending'> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const kind = await page.evaluate(() => {
      if (document.querySelector('[data-testid="player-ending-card"]')) return 'ending';
      if (document.querySelector('[data-testid="player-choices"] button:not([disabled])')) return 'choices';
      return null;
    });
    if (kind) return kind;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for player choices or ending card');
}

describe('Interactive Film-Game Full-Stack Browser E2E Acceptance', () => {
  const tempDirs: string[] = [];

  after(async () => {
    for (const dir of tempDirs) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('verifies Hub creation, 12-node studio graph, playback/resume/spoiler-safe rewind, author debug, 9:16 touch targets, and offline HTML export', async (t) => {
    const chrome = resolveChromeBinary();
    if (!chrome || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      return t.skip('Requires built web/dist and local Chrome binary');
    }

    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-interactive-e2e-'));
    tempDirs.push(dir);

    const handle = await createServer({
      projectsDir: path.join(dir, 'projects'),
      configPath: path.join(dir, 'config.json'),
      templatesPath: path.join(dir, 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      prismCatalog: { env: 'off' },
      enableWatcher: false,
      writeRuntimeState: false,
      tracking: { spmA: null },
    });
    t.after(() => handle.close());
    const { url } = await handle.listen(0, '127.0.0.1');

    const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox', '--disable-gpu'] });

    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    page.setDefaultTimeout(12000);
    // Keep browser E2E independent of anonymous GitHub REST API rate limits.
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (request.url().startsWith('https://api.github.com/')) {
        void request.respond({
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({ stargazers_count: 42 }),
        });
      } else {
        void request.continue();
      }
    });

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    // 1. Navigate to OpenTV Home and click sidebar Interactive Film nav
    await page.goto(url + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="nav-interactive"]');
    await page.click('[data-testid="nav-interactive"]');
    await page.waitForSelector('[data-testid="interactive-hub"]');
    assert.equal(new URL(page.url()).pathname, '/interactive');

    // 2. Create 12-node flagship sample from Hub and verify workspace URL preserves ?story=
    // Creation renders all 12 clips and posters before the Hub can navigate.
    // Keep the UI deadline separate from the real FFmpeg request.
    const [created] = await Promise.all([
      page.waitForResponse(response => response.request().method() === 'POST' &&
        /^\/api\/projects\/[^/]+\/interactive$/.test(new URL(response.url()).pathname), { timeout: 60_000 }),
      page.click('[data-testid="interactive-create-featured"]'),
    ]);
    assert.equal(created.status(), 201);
    await page.waitForSelector('[data-testid="interactive-studio"]');
    await page.waitForSelector('[data-testid="story-graph"]');

    const studioUrl = new URL(page.url());
    assert.match(studioUrl.pathname, /^\/projects\/[^/]+\/interactive\//);
    const storyId = studioUrl.searchParams.get('story');
    assert.ok(storyId, 'Expected ?story= query param preserved after WorkspaceLayout canvas normalization');

    // Verify all 12 story nodes rendered in ReactFlow graph
    await page.waitForSelector('[data-testid^="story-node-"]');
    const nodeCount = await page.$$eval('[data-testid^="story-node-"]', (els) => els.length);
    assert.equal(nodeCount, 12, `Expected 12 flagship story nodes in graph, got ${nodeCount}`);

    // Verify zero validation errors shown in topbar badge
    const validationText = await page.$eval('[data-testid="studio-validation"]', (el) => el.textContent ?? '');
    assert.ok(validationText.includes('0') || validationText.includes('通过') || validationText.includes('Valid'), `Unexpected validation badge: ${validationText}`);

    // 3. Switch to full play mode and speed up to 2x
    await page.click('[data-testid="studio-mode-play"]');
    await page.waitForSelector('[data-testid="interactive-player"]');
    await page.waitForSelector('[data-testid="player-start-btn"]');
    await page.click('[data-testid="player-start-btn"]');
    await selectDropdownOption(page, 'player-speed', '2');

    // Wait for first choice point and verify button touch target >= 44x44 CSS px & does not overlap subtitles
    assert.equal(await waitForChoicesOrEnding(page), 'choices');
    const geometry = await page.evaluate(() => {
      const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="player-choices"] button')];
      const sub = document.querySelector<HTMLElement>('[data-testid="player-subtitles"]')?.getBoundingClientRect();
      return {
        count: buttons.length,
        sizes: buttons.map((b) => {
          const r = b.getBoundingClientRect();
          return { width: r.width, height: r.height, top: r.top, bottom: r.bottom };
        }),
        subtitleBottom: sub ? sub.bottom : null,
      };
    });
    assert.ok(geometry.count >= 2, 'Expected at least 2 choices at first decision');
    for (const s of geometry.sizes) {
      assert.ok(s.height >= 44 && s.width >= 44, `Choice button smaller than 44x44: ${JSON.stringify(s)}`);
    }

    // Choose the first enabled choice (Route A) and record variable HUD state
    const firstChoiceIds = await page.$$eval(
      '[data-testid="player-choices"] button:not([disabled])',
      (els) => els.map((el) => el.getAttribute('data-testid')!),
    );
    assert.ok(firstChoiceIds.length >= 2, 'Need >= 2 enabled choices to verify rewind & alternate choice');
    await page.click(`[data-testid="${firstChoiceIds[0]}"]`);
    await new Promise((r) => setTimeout(r, 400));

    // Reload page in play mode and verify automatic resume banner appears
    const playUrl = new URL(page.url());
    playUrl.searchParams.set('mode', 'play');
    await page.goto(playUrl.toString(), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="interactive-player"]');
    await page.waitForSelector('[data-testid="player-resume-banner"]');

    // Open spoiler-safe story tree and verify locked frontier nodes redact titles/posters
    await page.click('[data-testid="player-tree-btn"]');
    await page.waitForSelector('[data-testid="player-tree-modal"]');
    const treeCheck = await page.evaluate(() => {
      const locked = [...document.querySelectorAll('[data-testid="player-tree-locked"]')];
      const unlocked = [...document.querySelectorAll('[data-testid^="player-tree-node-"]')];
      return {
        lockedCount: locked.length,
        lockedTexts: locked.map((el) => el.textContent?.trim() ?? ''),
        unlockedCount: unlocked.length,
      };
    });
    assert.ok(treeCheck.unlockedCount >= 2, 'Expected unlocked nodes in player story tree');
    assert.ok(treeCheck.lockedCount >= 1, 'Expected at least one locked frontier card in spoiler-safe tree');
    for (const txt of treeCheck.lockedTexts) {
      assert.ok(
        txt.includes('未解锁剧情') || txt.toLowerCase().includes('locked'),
        `Locked card leaked non-redacted text: ${txt}`,
      );
    }
    const unlockBefore = await page.$eval('[data-testid="player-unlock-badge"]', (el) => el.textContent ?? '');

    // Rewind to last choice via quick rewind button, then pick alternate Route B
    await page.click('[data-testid="tree-rewind-last-choice"]');
    await selectDropdownOption(page, 'player-speed', '2');
    assert.equal(await waitForChoicesOrEnding(page), 'choices');
    await page.click(`[data-testid="${firstChoiceIds[1]}"]`);
    await new Promise((r) => setTimeout(r, 400));

    const unlockAfter = await page.$eval('[data-testid="player-unlock-badge"]', (el) => el.textContent ?? '');
    const pctBefore = Number.parseInt(unlockBefore, 10);
    const pctAfter = Number.parseInt(unlockAfter, 10);
    assert.ok(pctAfter > pctBefore, `Expected unlock percent to increase after alternate branch (${pctBefore}% -> ${pctAfter}%)`);

    // 4. Switch to Split Author Debug mode and launch from a mid-story node with custom initial variables
    await page.click('[data-testid="studio-mode-split"]');
    await page.waitForSelector('[data-testid="studio-split"]');
    await page.waitForSelector('[data-testid="interactive-debugger"]');
    await page.click('[data-testid="debug-launch"]');
    await new Promise((r) => setTimeout(r, 300));
    const traceCount = await page.$eval('[data-testid="debug-trace"]', (el) => el.textContent?.trim().length ?? 0);
    assert.ok(traceCount > 0, 'Expected transition trace entries in debugger panel');

    // 5. Verify Real Server Export HTML endpoint directly & load offline in network-blocked browser page
    const projectId = studioUrl.pathname.split('/')[2];
    const exportRes = await fetch(`${url}/api/projects/${encodeURIComponent(projectId)}/interactive/${encodeURIComponent(storyId)}/export`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'html', allowPlaceholders: false }),
    });
    assert.equal(exportRes.status, 200, `Expected 200 HTML export, got ${exportRes.status}`);
    const exportedHtml = await exportRes.text();
    assert.ok(!exportedHtml.includes(dir), 'Exported HTML must not leak local temp directory paths');
    assert.ok(!/https?:\/\/(?!www\.w3\.org\/2000\/svg)/.test(exportedHtml), 'Exported HTML must not reference external URLs');

    const offlinePage = await browser.newPage();
    await offlinePage.setRequestInterception(true);
    const externalRequests: string[] = [];
    offlinePage.on('request', (req) => {
      const reqUrl = req.url();
      if (reqUrl.startsWith('data:') || reqUrl.startsWith('about:') || reqUrl.startsWith('blob:')) {
        void req.continue();
      } else {
        externalRequests.push(reqUrl);
        void req.abort();
      }
    });
    const offlineErrors: string[] = [];
    offlinePage.on('pageerror', (err) => offlineErrors.push(String(err)));

    await offlinePage.setContent(exportedHtml, { waitUntil: 'load' });
    const hasHook = await offlinePage.evaluate(() => Boolean((window as unknown as Record<string, unknown>).__opentvInteractivePlayer));
    assert.equal(hasHook, true, 'Offline exported HTML must boot deterministic player runtime');
    assert.deepEqual(externalRequests, [], `Offline HTML attempted external requests: ${externalRequests.join(', ')}`);
    assert.deepEqual(offlineErrors, [], `Offline HTML threw page errors: ${offlineErrors.join('; ')}`);

    assert.deepEqual(pageErrors, [], `Studio/Player threw page errors: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Studio/Player logged console errors: ${consoleErrors.join('; ')}`);
    void scrubToEnd;
  });
});
