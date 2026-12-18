import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from './fixtures/server.ts';
import { ffmpegMedia } from '../server/media/ffmpeg.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

test('exports survive dismissal, cancel only the selected job, and retry the submitted options', { timeout: 65000 }, async t => {
  const chrome = resolveChromeBinary();
  if (!chrome) return t.skip('Requires Chrome');
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-export-queue-'));
  const server = await createServer({ projectsDir: path.join(tmp, 'projects'), configPath: path.join(tmp, 'config.json'),
    templatesPath: path.join(tmp, 'templates.json'), webDistDir: path.resolve('web/dist'), enableWatcher: false });
  t.after(async () => { await server.close(); await rm(tmp, { recursive: true, force: true }); });
  const { project, canvas } = await server.store.createProject({ name: 'Export QA' });
  const clip = path.join(tmp, 'clip.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90:d=1', '-c:v', 'libx264', clip]);
  const source = await server.store.saveAssetBuffer(project.id, { filename: 'clip.mp4', buffer: await readFile(clip),
    kind: 'video', category: 'video' });
  await server.store.updateCanvas(project.id, canvas.id, {
    nodes: [{ id: 'shot', type: 'video', position: { x: 10, y: 80 }, data: { nodeType: 'video', status: 'completed', label: 'Shot', outputAssets: [source] } },
      { id: 'edit', type: 'editor', position: { x: 440, y: 80 }, data: { nodeType: 'editor', status: 'idle', label: 'Edit', editorTimeline: {
        aspectRatio: '16:9', fps: 24, resolution: '720p', subtitles: [],
        clips: [{ id: 'one', kind: 'video', track: 'video', label: 'Shot', assetPath: source.relativePath, startSec: 0, durationSec: 1 }],
      } } }], edges: [],
  });
  const { url } = await server.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath: chrome, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 900 });
  page.setDefaultTimeout(12000);
  const downloads = path.join(tmp, 'downloads');
  await mkdir(downloads);
  const client = await page.createCDPSession();
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, browserContextId: page.browserContext().id });
  await page.goto(`${url}/projects/${project.id}/canvas/${canvas.id}?lang=en`);
  const click = (id: string) => page.locator(`[data-testid="${id}"]`).click();
  const submitted = (endpoint: string) => page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(endpoint));
  const waitFile = async (match: (name: string) => boolean) => {
    const deadline = AbortSignal.timeout(12000);
    for (;;) {
      const name = (await readdir(downloads)).find(match);
      if (name) return path.join(downloads, name);
      if (deadline.aborted) assert.fail('Missing download: ' + match + '; files: ' + (await readdir(downloads)) +
        '; jobs: ' + JSON.stringify(server.executor.listJobs(project.id).map(j => [j.kind, j.status, j.error])));
      await delay(40);
    }
  };

  const realStitch = ffmpegMedia.stitchClips;
  let mode: 'cancel' | 'fail' | 'render' = 'cancel';
  const entered = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  t.mock.method(ffmpegMedia, 'stitchClips', async (options: Parameters<typeof realStitch>[0]) => {
    if (mode === 'cancel') {
      entered.resolve();
      await delay(30000, undefined, { signal: options.signal }).catch(() => aborted.resolve());
      options.signal?.throwIfAborted();
    }
    if (mode === 'fail') throw new Error('QA render failure');
    return realStitch(options);
  });
  await click('export-settings-btn');
  const first = submitted('/stitch');
  await click('export-confirm');
  const { jobId } = await (await first).json();
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="export-modal"]', { hidden: true });
  await page.locator('.otv-subbar-jobs-pill').click();
  await entered.promise;
  await click('cancel-job-' + jobId);
  await aborted.promise;
  assert.equal(server.executor.getJob(jobId)?.status, 'cancelled');
  assert.deepEqual(await readdir(downloads), []);
  await page.keyboard.press('Escape');

  mode = 'fail';
  await click('export-settings-btn');
  await page.locator('[data-testid="export-filename"]').fill('QA-local');
  const second = submitted('/stitch');
  await click('export-confirm');
  const res = await second;
  const original = res.request().postData();
  const failedId = (await res.json()).jobId;
  // Submission returns before the worker reaches the mocked stitcher.
  await t.waitFor(() => assert.equal(server.executor.getJob(failedId)?.status, 'error'));
  await page.keyboard.press('Escape');
  await page.locator('.otv-subbar-jobs-pill').click();
  mode = 'render';
  const retry = submitted('/stitch');
  await click('export-job-action-' + failedId);
  const retried = await retry;
  assert.deepEqual(JSON.parse(retried.request().postData()!), JSON.parse(original!));
  const movie = await waitFile(n => n === 'QA-local.mp4');
  assert.ok(Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', movie])) > 0);
  await rm(movie);
  await click('export-job-action-' + (await retried.json()).jobId);
  await waitFile(n => n.endsWith('.mp4'));
  await page.keyboard.press('Escape');

  // Hold the client read of the real result so dismissal definitely precedes download.
  let release = Promise.withResolvers<void>();
  let hold = true;
  await page.setRequestInterception(true);
  page.on('request', async req => {
    if (hold && req.method() === 'GET' && new URL(req.url()).pathname.includes('/jobs/')) await release.promise;
    await req.continue();
  });
  await click('share-bundle-btn');
  await click('export-bundle-mode-lightweight');
  const bundle = submitted('/export');
  await click('export-bundle-download');
  assert.equal(JSON.parse((await bundle).request().postData()!).mode, 'lightweight');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-testid="export-modal"]', { hidden: true });
  hold = false;
  release.resolve();
  assert.equal((await readFile(await waitFile(n => n.endsWith('.zip')))).subarray(0, 2).toString(), 'PK');

  // Stop a bundle while project files are being enumerated, before a ZIP is published.
  await click('share-bundle-btn');
  const indexRead = server.store.readAssetIndex.bind(server.store);
  const indexGate = Promise.withResolvers<void>();
  const indexEntered = Promise.withResolvers<void>();
  const pauseIndex = t.mock.method(server.store, 'readAssetIndex', async (root: string) => {
    indexEntered.resolve();
    await indexGate.promise;
    return indexRead(root);
  });
  const pendingBundle = submitted('/export');
  await click('export-bundle-download');
  const bundleId = (await (await pendingBundle).json()).jobId;
  try {
    await indexEntered.promise;
    await click('export-cancel-' + bundleId);
    await t.waitFor(() => assert.equal(server.executor.getJob(bundleId)?.status, 'cancelled'));
  } finally {
    indexGate.resolve();
    pauseIndex.mock.restore();
  }
  await page.waitForSelector('[data-testid="export-bundle-download"]:enabled');
  assert.equal((await fetch(`${url}/api/jobs/${bundleId}/download?projectId=${project.id}`)).status, 404);

  // Queue retries preserve both the sharing scope and the explicit chat-history choice.
  await click('export-bundle-mode-lightweight');
  await click('export-bundle-include-sessions');
  const failIndex = t.mock.method(server.store, 'readAssetIndex', async () => { throw new Error('QA bundle failure'); });
  const failingBundle = submitted('/export');
  await click('export-bundle-download');
  const failedBundle = await failingBundle;
  const failedBundleId = (await failedBundle.json()).jobId;
  await t.waitFor(() => assert.equal(server.executor.getJob(failedBundleId)?.status, 'error'));
  failIndex.mock.restore();
  await page.keyboard.press('Escape');
  await page.locator('.otv-subbar-jobs-pill').click();
  const retryBundle = submitted('/export');
  await click('export-job-action-' + failedBundleId);
  const newBundle = await retryBundle;
  assert.deepEqual(JSON.parse(newBundle.request().postData()!), { mode: 'lightweight', includeSessions: true });
  const newBundleId = (await newBundle.json()).jobId;
  await t.waitFor(() => assert.equal(server.executor.getJob(newBundleId)?.status, 'completed'));
  await page.keyboard.press('Escape');

  await click('open-video-editor-btn');
  release = Promise.withResolvers<void>();
  hold = true;
  const editorSubmit = submitted('/stitch');
  await click('render-export-btn');
  const editorJob = await (await editorSubmit).json();
  const status = await page.$eval('[data-testid="render-export-btn"]', e => e.textContent);
  assert.doesNotMatch(status ?? '', /%/);
  await click('close-video-editor-btn');
  await page.waitForSelector('[data-testid="video-editor-workbench"]', { hidden: true });
  hold = false;
  release.resolve();
  await waitFile(n => n === 'Edit.mp4');
  assert.equal(server.executor.getJob(editorJob.jobId)?.status, 'completed');
  assert.ok((await server.store.getCanvas(project.id, canvas.id)).nodes.find(n => n.id === 'edit')?.data.outputAssets?.length);
});
