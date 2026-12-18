import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { launchBrowser } from './helpers/browser.ts';
import { type HTTPRequest } from 'puppeteer-core';
import { createServer } from './fixtures/server.ts';
import { BRAND } from '../shared/brand.ts';
import { storagePrefix } from '../web/src/store/preferences.ts';
import type { CanvasNode, ProjectMetadata } from '../shared/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'web', 'dist');

// Valid 1x1 PNG so browser <img> previews decode with naturalWidth > 0.
const ONE_PX_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// OPEND-7182: both imported and local conversations must stay on the sender's device.
async function seedPrivateChats(project: ProjectMetadata) {
  for (const [id, dir] of [['legacy', 'sessions'], ['current', 'agent/sessions']]) {
    await mkdir(path.join(project.rootDir, dir), { recursive: true });
    await writeFile(path.join(project.rootDir, dir, id + '.json'), JSON.stringify({
      id, projectId: project.id, agentId: 'hermes', title: 'Private chat',
      messages: [{ id: 'm1', role: 'user', content: 'PRIVATE_CHAT_' + id }],
    }));
  }
}

async function assertSharedBundle(zip: JSZip) {
  for (const entry of Object.values(zip.files)) {
    assert.doesNotMatch(entry.name, /(?:^|\/)(?:agent|sessions)\//);
    if (!entry.dir && entry.name.endsWith('.json')) {
      assert.doesNotMatch(await entry.async('string'), /PRIVATE_CHAT_/);
    }
  }
}

function resolveChromeBinary(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter((v): v is string => Boolean(v));
  return candidates.find((p) => existsSync(p)) ?? null;
}

describe('OPEND-7091 Share Bundle & Export Modal', () => {
  it('exports .opentv.zip with RFC 5987 UTF-8 filename, zero local path leakage, and clean cross-environment import', async (t) => {
    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'opentv-7091-http-'));
    const serverA = await createServer({
      projectsDir: path.join(tmpRoot, 'env-a', 'projects'),
      configPath: path.join(tmpRoot, 'env-a', 'config.json'),
      templatesPath: path.join(tmpRoot, 'env-a', 'templates.json'),
      enableWatcher: false,
      tracking: { spmA: null },
    });
    const serverB = await createServer({
      projectsDir: path.join(tmpRoot, 'env-b', 'projects'),
      configPath: path.join(tmpRoot, 'env-b', 'config.json'),
      templatesPath: path.join(tmpRoot, 'env-b', 'templates.json'),
      enableWatcher: false,
      tracking: { spmA: null },
    });
    t.after(async () => {
      await serverA.close();
      await serverB.close();
      await rm(tmpRoot, { recursive: true, force: true });
    });

    const { project, canvas } = await serverA.store.createProject({
      name: 'QA-41730 · 雨夜追踪',
      kind: 'short-drama',
      aspectRatio: '9:16',
    });
    const asset = await serverA.store.saveAssetBuffer(project.id, {
      buffer: ONE_PX_PNG,
      filename: 'rain-keyframe.png',
      kind: 'image',
      category: 'image',
    });
    const textNode: CanvasNode = {
      id: 'node-text-1',
      type: 'text',
      position: { x: 80, y: 120 },
      data: {
        label: '剧情设定',
        nodeType: 'text',
        status: 'completed',
        prompt: '霓虹雨夜追踪开场镜头',
      },
    };
    const imageNode: CanvasNode = {
      id: 'node-img-1',
      type: 'image',
      position: { x: 420, y: 120 },
      data: {
        label: '首镜分镜',
        nodeType: 'image',
        status: 'completed',
        prompt: 'rainy neon alley',
        outputAssets: [asset],
      },
    };
    await serverA.store.updateCanvas(project.id, canvas.id, {
      nodes: [textNode, imageNode],
      edges: [{ id: 'edge-1', source: textNode.id, target: imageNode.id }],
    });
    const canvas2 = await serverA.store.createCanvas(project.id, { name: '画布 2' });

    await seedPrivateChats(project);
    const exportRes = await serverA.app.request(`/api/projects/${project.id}/export?wait=1`);
    assert.equal(exportRes.status, 200);
    assert.equal(exportRes.headers.get('content-type'), 'application/zip');

    const disposition = exportRes.headers.get('content-disposition') ?? '';
    assert.match(
      disposition,
      /^attachment; filename="[A-Za-z0-9._-]+\.opendesign-tv\.zip"; filename\*=UTF-8''[^;\s]+\.opendesign-tv\.zip$/,
      `Expected RFC 5987 Content-Disposition, got: ${disposition}`,
    );
    const utf8Match = disposition.match(/filename\*=UTF-8''([^;\s]+)/);
    assert.ok(utf8Match);
    const decodedUtf8Filename = decodeURIComponent(utf8Match[1]);
    assert.ok(decodedUtf8Filename.includes('雨夜追踪'), `Expected UTF-8 project name in filename*: ${decodedUtf8Filename}`);
    assert.ok(decodedUtf8Filename.endsWith('.opendesign-tv.zip'));

    const zipBytes = Buffer.from(await exportRes.arrayBuffer());
    const zip = await JSZip.loadAsync(zipBytes);
    await assertSharedBundle(zip);
    let sawProjectJson = false;
    for (const [entryName, entry] of Object.entries(zip.files)) {
      if (entry.dir || entryName.includes('/assets/')) continue;
      const text = await entry.async('string');
      assert.equal(text.includes(project.rootDir), false, `Archive leaked source rootDir in ${entryName}`);
      if (entryName.endsWith('/project.json') || entryName === 'project.json') {
        sawProjectJson = true;
        const meta = JSON.parse(text) as Record<string, unknown>;
        assert.equal('rootDir' in meta, false, 'project.json inside archive must omit rootDir');
      }
    }
    assert.equal(sawProjectJson, true);

    // Import into isolated Server B via HTTP multipart form upload and delete source on Server A.
    const form = new FormData();
    form.set('file', new File([zipBytes], decodedUtf8Filename, { type: 'application/zip' }));
    const importRes = await serverB.app.request('/api/projects/import?wait=1', {
      method: 'POST',
      body: form,
    });
    assert.equal(importRes.status, 201);
    const imported = (await importRes.json()) as { project: ProjectMetadata };
    assert.deepEqual(await serverB.agentRuntime.listSessions(imported.project.id), []);
    await serverA.store.deleteProject(project.id, { deleteFiles: true });

    const canvasesB = await serverB.store.listCanvases(imported.project.id);
    assert.equal(canvasesB.length, 2);
    assert.ok(canvasesB.some((c) => c.id === canvas2.id));

    const importedCanvas1 = await serverB.store.getCanvas(imported.project.id, canvas.id);
    assert.equal(importedCanvas1.nodes.length, 2);
    assert.equal(importedCanvas1.edges.length, 1);

    const assetRes = await serverB.app.request(
      `/api/projects/${imported.project.id}/assets/file?path=${encodeURIComponent(asset.relativePath)}`,
    );
    assert.equal(assetRes.status, 200);
    assert.deepEqual(Buffer.from(await assetRes.arrayBuffer()), ONE_PX_PNG);

    // Long project name with an emoji straddling the 48-code-unit slug boundary must not split
    // UTF-16 surrogates or throw URIError in filename* encoding.
    const { project: emojiProject } = await serverB.store.createProject({
      name: `${'a'.repeat(47)}🎬尾缀`,
    });
    const emojiExportRes = await serverB.app.request(`/api/projects/${emojiProject.id}/export?wait=1`);
    assert.equal(emojiExportRes.status, 200);
    const emojiDisposition = emojiExportRes.headers.get('content-disposition') ?? '';
    const emojiMatch = emojiDisposition.match(/filename\*=UTF-8''([^;\s]+)/);
    assert.ok(emojiMatch, `Expected filename* header for emoji project, got: ${emojiDisposition}`);
    assert.equal(decodeURIComponent(emojiMatch[1]), `${'a'.repeat(47)}🎬.opendesign-tv.zip`);
  });

  it('opens Export & Share modal directly on Share bundle tab without clipboard access or local path leakage, and roundtrips .opentv.zip into another environment', async (t) => {
    const chromePath = resolveChromeBinary();
    if (!chromePath || !existsSync(path.join(WEB_DIST_DIR, 'index.html'))) {
      t.skip('Chrome binary or built web/dist unavailable');
      return;
    }

    const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'opentv-7091-e2e-'));
    const serverA = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'env-a', 'projects'),
      configPath: path.join(tmpRoot, 'env-a', 'config.json'),
      templatesPath: path.join(tmpRoot, 'env-a', 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      tracking: { spmA: null },
    });
    const serverB = await createServer({
      port: 0,
      host: '127.0.0.1',
      projectsDir: path.join(tmpRoot, 'env-b', 'projects'),
      configPath: path.join(tmpRoot, 'env-b', 'config.json'),
      templatesPath: path.join(tmpRoot, 'env-b', 'templates.json'),
      webDistDir: WEB_DIST_DIR,
      enableWatcher: false,
      tracking: { spmA: null },
    });

    const browser = await launchBrowser(t, {
      executablePath: chromePath,
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    t.after(async () => {
      await browser.close().catch(() => undefined);
      if ('closeAllConnections' in serverA.server) serverA.server.closeAllConnections();
      if ('closeAllConnections' in serverB.server) serverB.server.closeAllConnections();
      await serverA.close().catch(() => undefined);
      await serverB.close().catch(() => undefined);
      await rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    });

    const { url: urlA } = await serverA.listen(0, '127.0.0.1');
    const { url: urlB } = await serverB.listen(0, '127.0.0.1');

    const { project, canvas } = await serverA.store.createProject({
      name: 'QA-41730 / 雨夜追踪 · Cut',
      kind: 'short-drama',
      aspectRatio: '9:16',
    });
    const asset = await serverA.store.saveAssetBuffer(project.id, {
      buffer: ONE_PX_PNG,
      filename: 'shot-01.png',
      kind: 'image',
      category: 'image',
    });
    await serverA.store.updateCanvas(project.id, canvas.id, {
      nodes: [
        {
          id: 'node-img-e2e',
          type: 'image',
          position: { x: 160, y: 120 },
          data: {
            label: '雨夜首镜',
            nodeType: 'image',
            status: 'completed',
            prompt: 'rainy neon night frame',
            outputAssets: [asset],
          },
        },
      ],
      edges: [],
    });
    const emptyCanvas = await serverA.store.createCanvas(project.id, { name: '空画布' });

    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)));

    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
    await page.evaluateOnNewDocument(() => {
      (window as unknown as { __clipboardWrites?: number }).__clipboardWrites = 0;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: () => {
            const w = window as unknown as { __clipboardWrites: number };
            w.__clipboardWrites = (w.__clipboardWrites ?? 0) + 1;
            return Promise.reject(new DOMException('Clipboard permission denied', 'NotAllowedError'));
          },
        },
      });
    });

    // 1. English UI check with denied clipboard
    await page.goto(urlA, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.evaluate((prefix) => {
      localStorage.setItem(prefix + 'locale', 'en-US');
      localStorage.setItem(prefix + 'theme', 'dark');
    }, storagePrefix);
    await page.goto(`${urlA}/projects/${project.id}/canvas/${canvas.id}`, {
      waitUntil: 'networkidle2',
      timeout: 20_000,
    });
    await page.waitForSelector('[data-testid="share-bundle-btn"]', { visible: true, timeout: 10_000 });

    const enBar = await page.evaluate(() => ({
      shareText: document.querySelector('[data-testid="share-bundle-btn"]')?.textContent?.trim(),
      exportText: document.querySelector('[data-testid="export-settings-btn"]')?.textContent?.trim(),
      bodyHasOldCopy: document.body.innerText.includes('Publish & Share'),
    }));
    assert.equal(enBar.shareText, 'Export & Share');
    assert.equal(enBar.exportText, 'Export video');
    assert.equal(enBar.bodyHasOldCopy, false);

    // Click Export & Share -> must open modal directly on bundle tab, 0 clipboard calls, 0 rootDir text
    await page.click('[data-testid="share-bundle-btn"]');
    await page.waitForSelector('[data-testid="export-modal"]', { visible: true, timeout: 10_000 });
    await page.waitForSelector('[data-testid="export-bundle-panel"]', { visible: true, timeout: 10_000 });

    const enModal = await page.evaluate((rootDir: string) => {
      const dl = document.querySelector<HTMLButtonElement>('[data-testid="export-bundle-download"]');
      return {
        clipboardWrites: (window as unknown as { __clipboardWrites?: number }).__clipboardWrites ?? -1,
        title: document.querySelector('#export-title')?.textContent?.trim(),
        bundleSelected: document.querySelector('[data-testid="export-tab-bundle"]')?.getAttribute('aria-selected'),
        videoSelected: document.querySelector('[data-testid="export-tab-video"]')?.getAttribute('aria-selected'),
        hasVideoConfirm: Boolean(document.querySelector('[data-testid="export-confirm"]')),
        downloadEnabled: dl?.disabled === false,
        downloadName: document.querySelector('.otv-export-bundle-filename')?.textContent ?? '',
        downloadText: dl?.textContent?.trim() ?? '',
        modalText: document.querySelector('[data-testid="export-modal"]')?.textContent ?? '',
        bodyLeaksRootDir: document.body.innerText.includes(rootDir),
      };
    }, project.rootDir);

    assert.equal(enModal.clipboardWrites, 0, 'Share bundle must never call navigator.clipboard.writeText');
    assert.equal(enModal.title, 'Export & Share');
    assert.equal(enModal.bundleSelected, 'true');
    assert.equal(enModal.videoSelected, 'false');
    assert.equal(enModal.hasVideoConfirm, false, 'Video stitch confirm button must be hidden on bundle tab');
    assert.equal(enModal.downloadEnabled, true);
    assert.ok(enModal.downloadName.endsWith('.opendesign-tv.zip'));
    assert.equal(enModal.downloadName.includes('/'), false, 'Download filename must sanitize path separators');
    assert.equal(enModal.downloadText, 'Download bundle');
    assert.equal(enModal.modalText.split('.opendesign-tv.zip').length - 1, 1);
    assert.ok(enModal.modalText.includes('All 2 canvases'));
    assert.ok(enModal.modalText.includes('Includes prompts and project settings'));
    assert.ok(enModal.modalText.includes('Local paths are automatically stripped'));
    assert.ok(!enModal.modalText.includes('Drag the bundle'));
    await page.click('[data-testid="export-import-help"]');
    await page.waitForSelector('.otv-export-help', { visible: true });
    const help = await page.$eval('.otv-export-help', el => el.textContent ?? '');
    assert.ok(help.includes(`Drag the bundle into ${BRAND.displayName} to continue editing.`), help);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.otv-export-help', { hidden: true, timeout: 3000 });
    assert.equal(enModal.bodyLeaksRootDir, false, 'UI must never display or toast local project.rootDir');

    const expectDialogFocus = async () => {
      await page.waitForSelector('[data-testid="export-modal"] [role="dialog"]:focus-within', { timeout: 3000 });
      for (const reverse of [false, true]) {
        if (reverse) await page.keyboard.down('Shift');
        for (let i = 0; i < 6; i++) {
          await page.keyboard.press('Tab');
          // Base UI forwards focus through an invisible guard at each end.
          await page.waitForSelector('[data-testid="export-modal"] [role="dialog"]:focus-within', { timeout: 1500 });
        }
        if (reverse) await page.keyboard.up('Shift');
      }
    };
    await expectDialogFocus();

    // Switch to Video tab inside modal -> Export confirm appears; Escape closes modal
    await page.click('[data-testid="export-tab-video"]');
    await page.waitForSelector('[data-testid="export-confirm"]', { visible: true, timeout: 10_000 });
    assert.equal(await page.$('[data-testid="export-destination"]'), null);
    assert.match(await page.$eval('.otv-export-name', el => el.textContent ?? ''), /\.mp4/);
    assert.match(await page.$eval('.otv-export-specs', el => el.textContent ?? ''), /00:03 · 24 fps · Silent/);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="export-modal"]', { hidden: true, timeout: 10_000 });
    await page.waitForSelector('[data-testid="share-bundle-btn"]:focus', { timeout: 3000 });

    // Clicking Export video opens directly on video tab
    await page.click('[data-testid="export-settings-btn"]');
    await page.waitForSelector('[data-testid="export-confirm"]', { visible: true, timeout: 10_000 });
    const videoSelected = await page.$eval('[data-testid="export-tab-video"]', (el) => el.getAttribute('aria-selected'));
    assert.equal(videoSelected, 'true');
    await page.waitForSelector('[data-testid="export-filename"]:focus', { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="export-modal"]', { hidden: true, timeout: 10_000 });
    await page.waitForSelector('[data-testid="export-settings-btn"]:focus', { timeout: 3000 });

    // Bundle download must stay disabled while canvas sync is in-flight ('syncing')
    let releaseSave: (() => void) | null = null;
    await page.setRequestInterception(true);
    const onInterceptedRequest = (req: HTTPRequest) => {
      if (req.method() === 'PUT' && /\/api\/projects\/[^/]+\/canvases\//.test(req.url())) {
        new Promise<void>((resolve) => {
          releaseSave = resolve;
        }).then(() => req.continue());
        return;
      }
      void req.continue();
    };
    page.on('request', onInterceptedRequest);
    const nodeBox = await page.$eval('.react-flow__node', (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(nodeBox.x, nodeBox.y);
    await page.mouse.down();
    await page.mouse.move(nodeBox.x + 24, nodeBox.y + 12, { steps: 5 });
    await page.mouse.up();
    await page.click('[data-testid="share-bundle-btn"]');
    await page.waitForSelector('[data-testid="export-bundle-download"]', { visible: true, timeout: 10_000 });
    const pendingState = await page.$eval('[data-testid="export-bundle-download"]', (el) => ({
      tagName: el.tagName,
      disabled: (el as HTMLButtonElement).disabled === true,
      href: el.getAttribute('href'),
    }));
    assert.equal(pendingState.tagName, 'BUTTON');
    assert.equal(pendingState.disabled, true);
    assert.equal(pendingState.href, null);
    await page.waitForFunction(() => Boolean((window as unknown as { __noop?: boolean }) || true));
    // Wait briefly for the 250ms debounce to dispatch the PUT so releaseSave is registered, then release
    const waitStart = Date.now();
    while (!releaseSave && Date.now() - waitStart < 2000) {
      await new Promise((r) => setTimeout(r, 25));
    }
    if (releaseSave) (releaseSave as () => void)();
    await page.waitForSelector('button[data-testid="export-bundle-download"]:enabled', { visible: true, timeout: 10_000 });
    page.off('request', onInterceptedRequest);
    await page.setRequestInterception(false);
    await page.keyboard.press('Escape');
    await page.waitForSelector('[data-testid="export-modal"]', { hidden: true, timeout: 10_000 });

    // Eligibility follows the current canvas, even when another canvas has media.
    const draftUrl = `${urlA}/projects/${project.id}/canvas/${emptyCanvas.id}`;
    await page.goto(draftUrl, { waitUntil: 'networkidle2', timeout: 20_000 });
    for (const id of ['share-bundle-btn', 'export-settings-btn']) {
      const button = `[data-testid="${id}"]`;
      await page.waitForSelector(button + ':disabled', { visible: true, timeout: 3000 });
      await page.click(button);
      assert.equal(await page.$('[data-testid="export-modal"]'), null);
    }
    await page.setViewport({ width: 520, height: 800 });
    await page.click('[data-testid="canvas-subbar-more-btn"]');
    await page.waitForSelector('[data-testid="more-menu-share"][aria-disabled="true"]', { timeout: 3000 });
    await page.keyboard.press('Escape');

    // A text-only draft can be shared via the overflow menu and the toolbar.
    await serverA.store.addNode(project.id, emptyCanvas.id, { type: 'text', data: { label: 'Draft' } });
    await page.reload({ waitUntil: 'networkidle2', timeout: 20_000 });
    await page.waitForSelector('[data-testid="export-settings-btn"]:enabled', { timeout: 5000 });
    await page.click('[data-testid="canvas-subbar-more-btn"]');
    await page.waitForSelector('[data-testid="more-menu-share"]', { visible: true });
    await page.click('[data-testid="more-menu-share"]');
    await page.waitForSelector('[data-testid="export-bundle-download"]:enabled', { visible: true, timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
    await page.waitForSelector('[data-testid="share-bundle-btn"]:enabled', { visible: true });
    await page.click('[data-testid="export-settings-btn"]');
    await page.waitForSelector('[data-testid="export-confirm"]:disabled', { visible: true, timeout: 5000 });
    assert.match(await page.$eval('.otv-export-no-media', el => el.textContent ?? ''), /No images or videos to export/);
    await expectDialogFocus();
    await page.click('[data-testid="export-tab-bundle"]');
    await page.waitForSelector('[data-testid="export-bundle-download"]:enabled', { visible: true });
    await page.click('[data-testid="export-modal"] .otv-modal-header button');
    await page.waitForSelector('[data-testid="export-settings-btn"]:focus', { timeout: 3000 });

    // 2. Chinese UI verification
    await page.evaluate((prefix) => {
      localStorage.setItem(prefix + 'locale', 'zh-CN');
    }, storagePrefix);
    await page.goto(`${urlA}/projects/${project.id}/canvas/${canvas.id}`, {
      waitUntil: 'networkidle2',
      timeout: 20_000,
    });
    await page.waitForSelector('[data-testid="share-bundle-btn"]', { visible: true, timeout: 10_000 });

    const zhBar = await page.evaluate(() => ({
      shareText: document.querySelector('[data-testid="share-bundle-btn"]')?.textContent?.trim(),
      exportText: document.querySelector('[data-testid="export-settings-btn"]')?.textContent?.trim(),
      bodyHasOldCopy: document.body.innerText.includes('发布与分享'),
    }));
    assert.equal(zhBar.shareText, '导出与分享');
    assert.equal(zhBar.exportText, '导出成片');
    assert.equal(zhBar.bodyHasOldCopy, false);

    await page.click('[data-testid="share-bundle-btn"]');
    await page.waitForSelector('[data-testid="export-bundle-download"]', { visible: true, timeout: 10_000 });

    const zhModal = await page.evaluate((rootDir: string) => ({
      clipboardWrites: (window as unknown as { __clipboardWrites?: number }).__clipboardWrites ?? -1,
      title: document.querySelector('#export-title')?.textContent?.trim(),
      downloadText: document.querySelector('[data-testid="export-bundle-download"]')?.textContent?.trim() ?? '',
      modalText: document.querySelector('[data-testid="export-modal"]')?.textContent ?? '',
      bodyLeaksRootDir: document.body.innerText.includes(rootDir),
    }), project.rootDir);

    assert.equal(zhModal.clipboardWrites, 0);
    assert.equal(zhModal.title, '导出与分享');
    assert.equal(zhModal.downloadText, '下载项目包');
    assert.equal(zhModal.modalText.split('.opendesign-tv.zip').length - 1, 1);
    assert.ok(zhModal.modalText.includes('自动移除本机路径'));
    assert.ok(zhModal.modalText.includes('全部 2 张画布'));
    assert.ok(!zhModal.modalText.includes('项目素材'));
    assert.equal(zhModal.bodyLeaksRootDir, false);

    const chatSwitch = '[data-testid="export-bundle-include-sessions"]';
    const bundleText = () => page.$eval('[data-testid="export-bundle-panel"]', el => el.textContent ?? '');
    assert.equal(await page.$eval(chatSwitch, el => el.getAttribute('aria-checked')), 'false');
    const chatWarning = /接收方可查看项目中的对话内容/;
    assert.doesNotMatch(await bundleText(), chatWarning);
    await page.click(chatSwitch);
    await page.waitForSelector(chatSwitch + '[aria-checked="true"]', { timeout: 3000 });
    assert.match(await bundleText(), chatWarning);
    await page.click('[data-testid="export-bundle-mode-lightweight"]');
    assert.equal(await page.$eval(chatSwitch, el => el.getAttribute('aria-checked')), 'true');
    await page.click(chatSwitch);
    await page.click('[data-testid="export-bundle-mode-full"]');
    assert.equal(await page.$eval(chatSwitch, el => el.getAttribute('aria-checked')), 'false');
    assert.doesNotMatch(await bundleText(), chatWarning);

    // 3. Import the actual archive downloaded by the browser into isolated Server B.
    await seedPrivateChats(project);
    const downloadPath = await mkdtemp(path.join(tmpRoot, 'download-'));
    const client = await page.createCDPSession();
    await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath, browserContextId: page.browserContext().id });
    // OPEND-7230: a stale asset index must not let a partial backup through.
    const original = path.join(project.rootDir, asset.relativePath);
    const moved = path.join(tmpRoot, 'moved.png');
    await rename(original, moved);
    await page.click('[data-testid="export-bundle-download"]');
    const warning = '[data-testid="archive-missing-assets"]';
    await page.waitForSelector(warning, { visible: true });
    const detail = await page.$eval(warning, el => el.textContent ?? '');
    assert.ok(detail.includes('雨夜首镜') && detail.includes(asset.relativePath));
    assert.ok(!detail.includes(project.rootDir));
    assert.deepEqual(await readdir(downloadPath), []);
    await rename(moved, original);
    const submitted = page.waitForResponse(res =>
      res.url() === `${urlA}/api/projects/${project.id}/export` && res.request().method() === 'POST',
    );
    await page.click('[data-testid="archive-missing-assets-confirm"]');
    assert.equal((await submitted).status(), 202);
    const findDownload = async () => (await readdir(downloadPath)).find(name => name.endsWith('.opendesign-tv.zip'));
    let filename = await findDownload();
    for (let i = 0; !filename && i < 200; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      filename = await findDownload();
    }
    assert.ok(filename && filename.includes('雨夜追踪'), `Expected Unicode archive name, got ${filename}`);
    const downloadedBuf = await readFile(path.join(downloadPath, filename));
    await assertSharedBundle(await JSZip.loadAsync(downloadedBuf));

    const form = new FormData();
    form.set('file', new File([downloadedBuf], filename, { type: 'application/zip' }));
    const importRes = await fetch(`${urlB}/api/projects/import?wait=1`, { method: 'POST', body: form });
    assert.equal(importRes.status, 201);
    const importedData = (await importRes.json()) as { project: ProjectMetadata };
    assert.deepEqual(await serverB.agentRuntime.listSessions(importedData.project.id), []);

    await page.goto(`${urlB}/projects/${importedData.project.id}/canvas/${canvas.id}`, {
      waitUntil: 'networkidle2',
      timeout: 20_000,
    });
    await page.waitForSelector('.react-flow__node', { visible: true, timeout: 10_000 });
    await page.locator('[data-testid="canvas-switcher-btn"]').click();
    await page.waitForSelector('.otv-canvas-switcher-item');
    const importedView = await page.evaluate(() => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.react-flow__node img'));
      return {
        nodeCount: document.querySelectorAll('.react-flow__node').length,
        canvasItems: document.querySelectorAll('.otv-canvas-switcher-item').length,
        loadedImages: imgs.filter((img) => img.complete && img.naturalWidth > 0).length,
      };
    });
    assert.equal(importedView.nodeCount, 1);
    assert.equal(importedView.canvasItems, 2);
    assert.ok(importedView.loadedImages >= 1, 'Imported project media asset must render in second environment');
    // Older bundles can still open. Show the missing reference and take the user to it.
    const partial = await JSZip.loadAsync(downloadedBuf);
    partial.remove(Object.keys(partial.files).find(name => name.endsWith('/' + asset.relativePath))!);
    const partialPath = path.join(tmpRoot, 'partial.opentv.zip');
    await writeFile(partialPath, await partial.generateAsync({ type: 'nodebuffer' }));
    await page.goto(urlB + '/projects');
    const upload = await page.waitForSelector('input[type=file][accept*=".opentv.zip"]');
    await upload!.uploadFile(partialPath);
    await page.waitForSelector(warning, { visible: true });
    await page.waitForSelector('.react-flow__node');
    assert.ok((await page.$eval(warning, el => el.textContent ?? '')).includes(asset.relativePath));
    await page.click('[data-testid="archive-missing-assets-confirm"]');
    await page.waitForSelector('.react-flow__node.selected[data-id="node-img-e2e"]');
    assert.deepEqual(pageErrors, [], `Unexpected browser page errors: ${pageErrors.join('; ')}`);
  });
});
