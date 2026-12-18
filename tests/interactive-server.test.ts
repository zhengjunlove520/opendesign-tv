import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Script } from 'node:vm';
import { Hono } from 'hono';
import JSZip from 'jszip';
import type { InteractiveStoryDocument, PlaySessionState, PlayerSpoilerSafeTree, ValidationReport } from '../shared/interactive-types.ts';
import type { CanvasNode } from '../shared/types.ts';
import { exportInteractiveStory } from '../server/interactive/exporter.ts';
import { lazyInteractive, mountLazyInteractive } from '../server/interactive/lazy.ts';
import { registerInteractiveRoutes, type RegisterInteractiveRoutesOptions } from '../server/interactive/routes.ts';
import { createInteractiveMcpTools } from '../server/mcp/interactive-tools.ts';
import { createDefaultMcpDeps } from '../server/mcp/tools.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';

const sample = { mode: 'template', templateId: 'midnight-station' } as const;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

async function setup(context: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-stories-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project, canvas } = await store.createProject({ name: '车站' });
  const projectId = project.id;
  const app = new Hono();
  const service = registerInteractiveRoutes(app, { store });
  const base = `/api/projects/${projectId}/interactive`;
  const request = (route: string, data?: unknown, method = data === undefined ? 'GET' : 'POST') =>
    app.request(route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  async function json(route: string, data?: unknown, method?: string) {
    const response = await request(route, data, method);
    const result = await response.json();
    assert.ok(response.ok, `${route} ${response.status} ${JSON.stringify(result)}`);
    return result;
  }
  return { root, store, project, projectId, canvas, service, base, request, json };
}

test('interactive REST creates a featured story, preserves versions and scopes project discovery', async context => {
  const { store, projectId, base, request, json, service } = await setup(context);
  const { templates } = await json('/api/interactive/templates');
  assert.equal(templates.find((item: { featured: boolean }) => item.featured).id, sample.templateId);
  const { story, validation } = await json(base, sample);
  assert.equal(validation.valid, true);
  const route = `${base}/${story.id}`;
  const saved = await json(route, { story: { ...story, title: '再会', projectId: 'other', schemaVersion: 999 } }, 'PUT');
  assert.notEqual(saved.story.revision, story.revision);
  assert.equal(saved.story.schemaVersion, 1);
  assert.equal(saved.story.projectId, projectId);
  assert.equal(saved.story.storyVersion, story.storyVersion);
  assert.deepEqual((await json(route)).story, saved.story);
  const next = await json(route, { ...saved.story, storyVersion: 2 }, 'PUT');
  assert.equal(next.story.storyVersion, 2);
  const { project } = await store.createProject({ name: '另一部' });
  await service.createStory(project.id, { mode: 'blank' });
  const { stories } = await json('/api/interactive/stories');
  assert.equal(stories.length, 2);
  const summary = stories.find((item: { projectId: string }) => item.projectId === projectId);
  assert.equal(summary.projectName, '车站');
  assert.equal(summary.publishable, true);
  assert.equal(summary.errorCount, 0);
  assert.deepEqual((await json(base)).stories, [summary]);
  const scoped = await store.withProjectAccess(key => key === projectId, () => json('/api/interactive/stories'));
  assert.deepEqual(scoped.stories, [summary]);
  assert.equal((await json(`${route}/validate`, { maxStatesBudget: 1 })).validation.budgetExceeded, true);
  assert.equal((await json(`${route}/simulate`, { enumerateAll: true })).simulation.reachableEndingIds.length, 3);
  assert.equal((await request(route, { story: { ...story, id: 'other-story' } }, 'PUT')).status, 400);
  assert.equal((await request(`${base}/..%2Fsecret`)).status, 400);
  assert.equal((await request(base, { mode: 'script' })).status, 400);
  assert.equal((await request(`${route}/swap-media`, { nodeId: 'bad', media: {} })).status, 400);
  assert.equal((await json(route, undefined, 'DELETE')).ok, true);
  assert.equal((await request(route)).status, 404);
});

test('project and canvas misses return 404 without masking unrelated provider failures', async context => {
  const { store, projectId, base, request, service } = await setup(context);
  assert.equal((await request('/api/projects/missing-project/interactive')).status, 404);
  assert.equal((await request(`${base}/import-canvas`, { canvasId: 'missing-canvas' })).status, 404);
  const app = new Hono();
  const unavailable = async () => { throw new Error('Model not found'); };
  registerInteractiveRoutes(app, { store, providers: { generateImage: unavailable, generateVideo: unavailable } });
  const { story } = await service.createStory(projectId, { mode: 'blank' });
  const response = await app.request(`${base}/${story.id}/generate-node`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: 'image', nodeId: story.startNodeId }),
  });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).code, 'INTERACTIVE_FAILED');
});

test('canvas import preserves shot dialogue, linked and standalone media, order and original file bytes', async context => {
  const { store, project, projectId, canvas, base, json } = await setup(context);
  const image = await store.saveAssetBuffer(projectId, { filename: 'frame.png', buffer: png });
  const video = await store.saveAssetBuffer(projectId, { filename: 'clip.mp4', buffer: Buffer.from('clip'), durationSec: 8 });
  const audio = await store.saveAssetBuffer(projectId, { filename: 'track.mp3', buffer: Buffer.from('track') });
  function source(type: CanvasNode['type'], left: number, data: Partial<CanvasNode['data']>): CanvasNode {
    return { id: type, type, position: { x: left, y: 0 }, data: { label: type, nodeType: type, status: 'completed', ...data } };
  }
  const shot = { id: 'shot-1', index: 1, title: '雨夜', scene: '车站', visualPrompt: '雨中', dialogue: '等车吗？', durationSec: 4 };
  await store.updateCanvas(projectId, canvas.id, {
    nodes: [
      source('video', 20, { outputAssets: [video] }), source('image', 10, { outputAssets: [image] }),
      source('script', 50, { scriptShots: [shot, { ...shot, id: 'shot-2', index: 2, videoNodeId: 'video' }] }),
      source('audio', 60, { outputAssets: [audio] }), source('editor', 70, {
        editorTimeline: { fps: 24, aspectRatio: '16:9', resolution: '720p', clips: [], subtitles: [], lastRenderedAssetPath: video.relativePath },
      }),
    ],
    edges: [{ id: 'first', source: 'script', target: 'image' }, { id: 'second', source: 'image', target: 'video' }],
  });
  const file = path.join(project.rootDir, project.canvases[0].file);
  const before = await readFile(file);
  const { story, importedNodes, validation } = await json(`${base}/import-canvas`, {});
  assert.equal(importedNodes, 6);
  assert.equal(story.sourceCanvasId, canvas.id);
  assert.equal(validation.valid, true);
  assert.deepEqual(validation.reachableNodeIds, story.nodes.map((node: { id: string }) => node.id));
  assert.equal(story.nodes[0].media.sourceShotId, shot.id);
  assert.equal(story.nodes[0].dialogue, shot.dialogue);
  assert.match(story.nodes[0].media.url, /^data:image\/svg/);
  assert.equal(story.nodes[1].media.assetPath, video.relativePath);
  assert.equal(story.nodes[2].media.url, image.url);
  assert.equal(story.nodes[3].media.durationMs, 8000);
  assert.equal(story.nodes[4].media.audioUrl, audio.url);
  assert.equal(story.nodes[5].media.sourceCanvasNodeId, 'editor');
  assert.equal(story.nodes[5].media.assetPath, video.relativePath);
  assert.equal(story.nodes[5].role, 'ending');
  assert.deepEqual(await readFile(file), before);
});

test('swap reports exact 8s to 4s overflow, blocks export, repairs and reverts without losing choices', async context => {
  const { store, projectId, base, json, request, service } = await setup(context);
  const { story } = await service.createStory(projectId, sample);
  const route = `${base}/${story.id}`;
  const first = await store.saveAssetBuffer(projectId, { filename: 'first.png', buffer: png });
  const second = await store.saveAssetBuffer(projectId, { filename: 'second.png', buffer: png });
  const media = { kind: 'image' as const, durationMs: 8000, assetPath: first.relativePath };
  story.nodes = [1, 2, 3].map(index => ({
    id: `scene-${index}`, code: `S${index}`, title: '车站', position: { x: index, y: 0 },
    media, role: index === 3 ? 'ending' : 'main', events: [], choices: [],
    nextNodeId: index < 3 ? `scene-${index + 1}` : null,
    ending: index === 3 ? { id: 'last', title: '到达', kind: 'good' } : undefined,
  }));
  const start = story.nodes[0];
  const nodeId = story.startNodeId = start.id;
  start.events = [{ id: 'early', kind: 'variable_adjust', triggerAtMs: 2000 }, { id: 'late', kind: 'variable_adjust', triggerAtMs: 7000 }];
  start.choices = [{ id: 'go', label: '进入', targetNodeId: 'scene-2' }];
  start.nextNodeId = null;
  start.choiceTrigger = { mode: 'at_time', triggerAtMs: 7500 };
  story.description = '/Users/name/key C:\\private\\file https://example.invalid/x </script><script>bad()</script>';
  delete story.coverAssetPath;
  delete story.coverUrl;
  await json(route, { story: { ...story, apiKey: ['secret', 'value'].join('-'), rootDir: '/Users/test' } }, 'PUT');
  const swap = await json(`${route}/swap-media`, { nodeId, media: { ...media, assetPath: second.relativePath, durationMs: 4000 } });
  assert.equal(swap.report.previousDurationMs, 8000);
  assert.equal(swap.report.nextDurationMs, 4000);
  assert.equal(swap.report.affectedNodeIds.length, 3);
  assert.deepEqual(swap.report.outOfBoundsEvents, [
    { eventId: 'late', label: 'variable_adjust', triggerAtMs: 7000, maxAllowedMs: 4000 },
  ]);
  assert.deepEqual(swap.report.choiceTriggerOutOfBounds, { triggerAtMs: 7500, maxAllowedMs: 4000 });
  const blocked = await request(`${route}/export`, { format: 'zip', allowPlaceholders: true });
  assert.equal(blocked.status, 422);
  const error = await blocked.json();
  assert.equal(error.code, 'EXPORT_BLOCKED');
  assert.equal(error.validation.issues[0].code, 'timing_out_of_bounds');
  const fixed = await json(`${route}/fix-timing`, { nodeId });
  assert.equal(fixed.fixedCount, 2);
  assert.equal(fixed.validation.valid, true);
  assert.deepEqual(fixed.story.nodes[0].choices, start.choices);
  for (const format of ['zip', 'html']) {
    const response = await request(`${route}/export`, { format });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Disposition')!, new RegExp(`\\.${format}"$`));
    const summary = JSON.parse(Buffer.from(response.headers.get('X-Interactive-Export-Summary')!, 'base64').toString());
    assert.equal(summary.dedupedAssetCount, 1);
    assert.equal(summary.referencedAssetCount, 3);
    const data = Buffer.from(await response.arrayBuffer());
    assert.equal(summary.sizeBytes, data.length);
    let html = data.toString();
    if (format === 'zip') {
      const zip = await JSZip.loadAsync(data);
      assert.ok(zip.file('README.txt'));
      const files = Object.keys(zip.files).filter(file => file.startsWith('assets/'));
      assert.equal(files.length, 1);
      assert.deepEqual(await zip.file(files[0])!.async('nodebuffer'), png);
      const manifest = await zip.file('story.json')!.async('string');
      assert.doesNotMatch(manifest, /https?:\/\/|\/Users\/|C:\\|secret-value|previousMedia|rootDir|apiKey/);
      for (const node of JSON.parse(manifest).nodes) assert.equal(node.media.assetPath, `./${files[0]}`);
      html = await zip.file('index.html')!.async('string');
    } else {
      assert.equal(html.split(png.toString('base64')).length, 2);
    }
    assert.match(html, /__opentvInteractivePlayer/);
    assert.doesNotMatch(html, /https?:\/\/|\/Users\/|C:\\|secret-value|<\/script><script>bad/);
    new Script(html.match(/<script>([\s\S]+)<\/script>/)![1]);
  }
  const restored = await json(`${route}/revert-media`, { nodeId });
  assert.equal(restored.reverted, true);
  assert.equal(restored.story.nodes[0].media.durationMs, 8000);
  assert.equal(restored.story.nodes[0].media.assetPath, first.relativePath);
});

test('export fails closed on placeholders, unavailable assets, traversal, external URLs and symbolic links', async context => {
  const { store, project, projectId, service, root } = await setup(context);
  const { story } = await service.createStory(projectId, { mode: 'script', scriptText: '## 雨夜\n车站里没有人。' });
  const reject = async (code: string) => assert.rejects(
    exportInteractiveStory(store, story, { format: 'html', allowPlaceholders: code !== 'unconfirmed_placeholder' }),
    (error: Error & { status?: number; code?: string; validation?: ValidationReport }) =>
      error.status === 422 && error.code === 'EXPORT_BLOCKED' && !!error.validation?.issues.some(issue => issue.code === code),
  );
  await reject('unconfirmed_placeholder');
  assert.ok((await exportInteractiveStory(store, story, { format: 'html', allowPlaceholders: true })).buffer.length);
  await symlink(path.join(project.rootDir, 'project.json'), path.join(project.rootDir, 'assets', 'link.png'));
  for (const assetPath of ['assets/link.png', 'assets/missing.png', '../other/x.png', '/Users/name/x.png', 'https://example.invalid/x.png']) {
    story.nodes[0].media = { kind: 'image', durationMs: 3000, assetPath };
    await reject('missing_media');
  }
  const { project: other } = await store.createProject({ name: '隔离' });
  await symlink(root, path.join(other.rootDir, 'interactive'), 'dir');
  await assert.rejects(service.createStory(other.id, sample), /Unsafe interactive directory/);
  await assert.rejects(service.getStory(projectId, '../project'));
});

test('concurrent edits from separate services preserve both media changes and leave no lock or temp files', async context => {
  const { project, projectId, service, root } = await setup(context);
  const { story } = await service.createStory(projectId, sample);
  const second = registerInteractiveRoutes(new Hono(), { store: new ProjectStore(root) });
  const media = { kind: 'placeholder' as const, durationMs: 4800 };
  await Promise.all([
    service.swapNodeMedia(projectId, story.id, story.nodes[0].id, media),
    second.swapNodeMedia(projectId, story.id, story.nodes[1].id, media),
  ]);
  const updated = await service.getStory(projectId, story.id);
  assert.deepEqual(updated.story.nodes.slice(0, 2).map(node => node.media.durationMs), [4800, 4800]);
  assert.equal(updated.story.storyVersion, story.storyVersion);
  assert.deepEqual(await readdir(path.join(project.rootDir, 'interactive')), [`${story.id}.json`]);
});

test('budget exhaustion alone blocks export even when placeholders are permitted', async context => {
  const { store, projectId, service } = await setup(context);
  const { story } = await service.createStory(projectId, { mode: 'blank' });
  story.nodes = Array.from({ length: 12 }, (_, index) => ({
    ...story.nodes[0], id: `budget-${index}`, role: index === 11 ? 'ending' : 'main',
    choices: index === 11 ? [] : ['left', 'right'].map(id => ({
      id, label: id, targetNodeId: `budget-${index + 1}`,
    })),
  }));
  story.startNodeId = story.nodes[0].id;
  await assert.rejects(exportInteractiveStory(store, story, { format: 'html', allowPlaceholders: true }),
    (error: Error & { status?: number; validation?: ValidationReport }) =>
      error.status === 422 && error.validation?.budgetExceeded === true && !error.validation.issues.length);
});

test('interactive MCP tools validate, enumerate three endings and export within the project', async context => {
  const { root, project, projectId, store } = await setup(context);
  const tools = createInteractiveMcpTools();
  assert.equal(tools.length, 8);
  const deps = createDefaultMcpDeps({ projectsRoot: root, configPath: path.join(root, 'config.json') });
  function invoke(name: string, args: Record<string, unknown>) {
    return tools.find(tool => tool.name === `opentv_interactive_${name}`)!.handler({ projectId, ...args }, deps);
  }
  const created = await invoke('create', sample);
  const story = created.story as InteractiveStoryDocument;
  const item = { storyId: story.id };
  assert.deepEqual(JSON.parse(JSON.stringify((await invoke('get', item)).story)), JSON.parse(JSON.stringify(story)));
  const { validation } = await invoke('validate', { ...item, strictMedia: true });
  assert.equal((validation as ValidationReport).publishable, true);
  const { simulation } = await invoke('simulate', { ...item, enumerateAll: true });
  assert.ok(simulation && typeof simulation === 'object' && 'reachableEndingIds' in simulation);
  assert.equal(new Set(simulation.reachableEndingIds as string[]).size, 3);
  const result = await invoke('export', { ...item, format: 'zip' });
  assert.match(String(result.relativePath), /^exports\/interactive\/[\w-]+\.zip$/);
  assert.ok(!JSON.stringify(result).includes(root));
  const zip = await JSZip.loadAsync(await readFile(path.join(project.rootDir, String(result.relativePath))));
  assert.ok(zip.file('index.html'));
  assert.doesNotMatch(await zip.file('index.html')!.async('string'), /https?:\/\/|\/Users\//);
  await rm(path.join(project.rootDir, 'exports'), { recursive: true });
  await symlink(root, path.join(project.rootDir, 'exports'), 'dir');
  await assert.rejects(invoke('export', { ...item, format: 'html' }), /Unsafe interactive directory/);
  const { project: other } = await store.createProject({ name: '无权限项目' });
  deps.canAccessProject = key => key === projectId;
  await assert.rejects(invoke('create', { ...sample, projectId: other.id }), /Project not found/);
});

test('offline player in Chrome restores progress, rewinds variables, gates choices and processes timed events', async context => {
  const executablePath = resolveChromeBinary();
  if (!executablePath) return context.skip('Requires local CHROME_PATH.');
  const { root, store, projectId, service } = await setup(context);
  const { story } = await service.createStory(projectId, sample);
  for (const node of story.nodes) {
    node.media.durationMs = 150;
    for (const event of node.events) event.triggerAtMs = 60;
    if (node.choiceTrigger?.mode === 'at_time') node.choiceTrigger.triggerAtMs = 60;
  }
  const browser = await launchBrowser(context, { executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const problems: string[] = [];
    page.on('pageerror', error => problems.push(String(error)));
    page.on('request', request => { if (/^https?:/i.test(request.url())) problems.push(request.url()); });
    const state = () => page.evaluate<[], () => PlaySessionState>('window.__opentvInteractivePlayer.getState()');
    const tree = () => page.evaluate<[], () => PlayerSpoilerSafeTree>('window.__opentvInteractivePlayer.getTree()');
    const waitFor = (status: string) => page.waitForFunction(`window.__opentvInteractivePlayer.getState().status === "${status}"`);
    async function play() {
      const { buffer } = await exportInteractiveStory(store, story, { format: 'html' });
      const file = path.join(root, `play-${story.storyVersion}.html`);
      await writeFile(file, buffer);
      await page.goto(pathToFileURL(file).href);
      assert.deepEqual(problems, [], 'Offline player must initialize without errors or remote requests');
      assert.equal(await page.title(), story.title);
      assert.equal(await page.$eval('#restart', button => button.textContent), '重新开始');
    }
    await play();
    await waitFor('awaiting_choice');
    assert.equal((await tree()).unlockPercent, 8);
    assert.equal((await tree()).nodes.filter(node => node.visibility === 'locked_frontier').length, 2);
    assert.equal(await page.evaluate('document.getElementById("image").naturalWidth > 0'), true);
    assert.deepEqual(await page.evaluate(`['believe','believe'].map(id => window.__opentvInteractivePlayer.choose(id))`), [true, false]);
    await waitFor('awaiting_choice');
    assert.equal((await state()).variables.trust, 1);
    await page.reload();
    assert.equal((await state()).currentNodeId, 'ticket');
    await page.click('#prompt button');
    await waitFor('awaiting_choice');
    assert.equal((await state()).variables.found_key, true);
    await page.click('#prompt button');
    await waitFor('ended');
    assert.equal((await state()).completedEnding?.id, 'true');
    await page.click('#back');
    assert.equal((await state()).currentNodeId, 'signal');
    await page.click('#openTree');
    await page.click('#tree button:nth-of-type(2)');
    assert.deepEqual((await state()).variables, { trust: 0, found_key: false });
    assert.equal((await tree()).unlockedEndings, 1);
    story.storyVersion++;
    story.aspectRatio = '9:16';
    const first = story.nodes[0];
    first.choiceTrigger = { mode: 'at_time', triggerAtMs: 10, countdownMs: 150, timeoutChoiceId: 'believe' };
    const ticket = story.nodes[1];
    ticket.events.push({ id: 'spot', kind: 'hotspot', triggerAtMs: 30, pauseClip: true,
      hotspot: { xPct: 50, yPct: 40, widthPct: 5, heightPct: 5, label: '翻开车票', targetNodeId: 'key' } });
    const key = story.nodes.find(node => node.id === 'key')!;
    key.events.push({ id: 'challenge', kind: 'qte', triggerAtMs: 80, qte: {
      prompt: '握紧', key: 'F', requiredTaps: 2, windowMs: 3000, successTargetNodeId: 'arrival', failTargetNodeId: 'loop',
    } });
    await page.setViewport({ width: 390, height: 844 });
    await play();
    await page.waitForSelector('.spot');
    assert.equal((await state()).currentNodeId, 'ticket');
    assert.equal(await page.evaluate('document.querySelector(".spot").offsetWidth >= 44'), true);
    await page.click('.spot');
    await waitFor('awaiting_qte');
    await page.keyboard.press('f');
    await page.click('#qte');
    await waitFor('awaiting_choice');
    const result = await state();
    assert.ok(['timeout', 'hotspot', 'qte_success'].every(trigger => result.trace.some(step => step.trigger === trigger)));
    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
  }
});

test('P0/P1 hardening: canAccessProject scopes GET /interactive/stories, hosted prefix rewrites URLs, dialogue slashes stay intact, and SVG scripts are stripped', async context => {
  const { store, projectId, service } = await setup(context);
  const { project: secretProject } = await store.createProject({ name: '私密项目' });
  const { story: visibleStory } = await service.createStory(projectId, sample);
  await service.createStory(secretProject.id, sample);

  const scopedApp = new Hono();
  registerInteractiveRoutes(scopedApp, {
    store,
    canAccessProject: (_c, id) => id === projectId,
  });

  // Cross-project list must only return allowed project's stories
  const listRes = await scopedApp.request('/api/interactive/stories');
  assert.equal(listRes.status, 200);
  const { stories } = (await listRes.json()) as { stories: Array<{ projectId: string }> };
  assert.equal(stories.length, 1);
  assert.equal(stories[0].projectId, projectId);

  // Hosted /api/opentv prefix rewrites local asset URLs cleanly
  const imgBytes = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">'
    + '<script>alert(1)</script>'
    + '<sc<script/>ript>alert(2)</sc<script/>ript>'
    + '<scr<iframe/>ipt>alert(3)</scr<iframe/>ipt>'
    + '<foreignObjec<iframe/>t><body>x</body></foreignObjec<iframe/>t>'
    + '<a href="&#x99999999;"><rect width="64" height="64" onclick="alert(4)"/></a></svg>',
  );
  const savedAsset = await store.saveAssetBuffer(projectId, {
    buffer: imgBytes,
    filename: 'panel.svg',
    kind: 'image',
    category: 'scene',
  });
  await service.swapNodeMedia(projectId, visibleStory.id, visibleStory.nodes[0].id, {
    kind: 'image',
    assetPath: savedAsset.relativePath,
    durationMs: 4000,
  });
  const hostedRes = await scopedApp.request(`/api/opentv/projects/${projectId}/interactive/${visibleStory.id}`);
  assert.equal(hostedRes.status, 200);
  const hostedPayload = (await hostedRes.json()) as { story: InteractiveStoryDocument };
  assert.ok(hostedPayload.story.nodes[0].media.url?.startsWith('/api/opentv/projects/'), `Expected /api/opentv/ prefix, got ${hostedPayload.story.nodes[0].media.url}`);

  // Preserve ordinary slash in dialogue ("是 / 否") and strip SVG <script> / on* handlers in ZIP export
  hostedPayload.story.nodes[0].dialogue = '你选 是 / 否 ？';
  await service.saveStory(projectId, hostedPayload.story);
  const { story: latest } = await service.getStory(projectId, visibleStory.id);
  const exported = await exportInteractiveStory(store, latest, { format: 'zip' });
  const zip = await JSZip.loadAsync(exported.buffer);
  const storyJsonText = await zip.file('story.json')!.async('string');
  assert.ok(storyJsonText.includes('你选 是 / 否 ？'), 'Ordinary slash in dialogue must not be mangled');
  const svgEntry = Object.keys(zip.files).find(name => name.startsWith('assets/') && name.endsWith('.svg'));
  assert.ok(svgEntry, 'Expected deduped SVG asset in ZIP');
  const svgContent = await zip.file(svgEntry!)!.async('string');
  assert.ok(
    !/<(?:script|iframe|foreignObject)/i.test(svgContent) && !/onclick=/i.test(svgContent),
    `SVG asset must strip nested scripts, iframes, foreignObject and event handlers: ${svgContent}`,
  );
});


test('lazyInteractive shares the in-flight router and retries after a failed init', async context => {
  const { store } = await setup(context);
  let failures = 1;
  const options = {
    get store() {
      if (failures-- > 0) throw new Error('interactive init failed');
      return store;
    },
  } as RegisterInteractiveRoutesOptions;
  const load = lazyInteractive(options);
  const first = load();
  const second = load();
  assert.strictEqual(first, second);
  await assert.rejects(first, /interactive init failed/);
  const retry = load();
  assert.notStrictEqual(retry, first);
  const { app } = await retry;
  assert.equal((await app.request('/api/interactive/templates')).status, 200);
  assert.strictEqual(load(), retry);
});

test('mountLazyInteractive serves both API prefixes and enforces project access', async context => {
  const { store, projectId } = await setup(context);
  const { project: secretProject } = await store.createProject({ name: '私密项目' });
  const app = new Hono();
  mountLazyInteractive(app, lazyInteractive({
    store,
    canAccessProject: (_c, id) => id === projectId,
  }));
  const request = (route: string, data?: unknown, method = data === undefined ? 'GET' : 'POST') =>
    app.request(route, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

  for (const prefix of ['/api', '/api/opentv']) {
    const templates = await request(`${prefix}/interactive/templates`);
    assert.equal(templates.status, 200);
    assert.equal((await templates.json()).templates.find((item: { featured: boolean }) => item.featured).id, sample.templateId);
  }
  const created = await request(`/api/opentv/projects/${projectId}/interactive`, sample);
  assert.equal(created.status, 201);
  const { story } = await created.json();
  const listed = await request(`/api/projects/${projectId}/interactive`);
  assert.equal(listed.status, 200);
  assert.deepEqual((await listed.json()).stories.map((item: { id: string }) => item.id), [story.id]);
  const fetched = await request(`/api/opentv/projects/${projectId}/interactive/${story.id}`);
  assert.equal(fetched.status, 200);
  assert.equal((await fetched.json()).story.id, story.id);

  assert.equal((await request(`/api/projects/${secretProject.id}/interactive`)).status, 404);
  assert.equal((await request(`/api/opentv/projects/${secretProject.id}/interactive`)).status, 404);
  assert.equal((await request(`/api/projects/${secretProject.id}/interactive/${story.id}`)).status, 404);
  assert.equal((await request(`/api/opentv/projects/${secretProject.id}/interactive/${story.id}`)).status, 404);
  const all = await request('/api/interactive/stories');
  assert.equal(all.status, 200);
  assert.deepEqual((await all.json()).stories.map((item: { projectId: string }) => item.projectId), [projectId]);
});
