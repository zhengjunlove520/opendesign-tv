import { stubAgentReply } from './agents/loopback.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import JSZip from 'jszip';
import { createServer } from './fixtures/server.ts';
import { mediaFilename, projectMediaFile } from '../shared/media-download.ts';
import { storedAsset } from '../server/projects/asset-paths.ts';
import { buildAssetUrl, isSafeRelativeAssetPath } from '../shared/asset-urls.ts';
import type { AssetRef, CanvasNode } from '../shared/types.ts';
import { exportProjectZip, importProjectZip } from '../server/projects/archive.ts';
import { ProjectStore } from '../server/projects/store.ts';

const external = ['http://example.org/a', 'https://example.org/b', 'blob:example', 'data:image/png;base64,YQ=='];
const relativePath = 'assets/images/片段 + 100%.png';
const legacyUrl = `/api/projects/old/assets/file?path=${encodeURIComponent(relativePath)}`;

test('OPEND-7326: unindexed siblings retain distinct, stable identities across filtered reads', async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-asset-ids-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project } = await store.createProject({ name: 'Siblings' });
  const names = ['final-01.srt', 'final-02.srt', 'final-01.mp4'];
  for (const name of names) await writeFile(path.join(project.rootDir, 'assets/videos', name), name);
  const assets = await store.listProjectAssets(project.id);
  assert.equal(new Set(assets.map(asset => asset.id)).size, names.length);
  const scripts = await new ProjectStore(root).listAssets(undefined, { kind: 'script' });
  assert.equal(scripts.length, 2);
  for (const script of scripts) {
    assert.equal(script.id, assets.find(asset => asset.relativePath === script.relativePath)?.id);
  }
});

test('OPEND-7326: final video sidecars belong to scripts even with a stale index', async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-sidecars-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const { project } = await store.createProject({ name: 'Subtitles' });
  for (const name of ['final-01.mp4', 'final-01.srt', 'final-02.SRT', 'final-03.vtt']) {
    await writeFile(path.join(project.rootDir, 'assets/videos', name), name);
  }
  const indexed = await store.registerExistingAsset(project.id, 'assets/videos/final-02.SRT', {
    kind: 'image', category: 'final', role: 'final', mimeType: 'image/png', width: 1, height: 1,
  });
  const finals = await store.listProjectAssets(project.id, { category: 'final' });
  assert.deepEqual(finals.map(asset => asset.name), ['final-01.mp4']);
  const scripts = await store.listProjectAssets(project.id, { kind: 'script', category: 'script' });
  assert.deepEqual(scripts.map(asset => asset.name).sort(), ['final-01.srt', 'final-02.SRT', 'final-03.vtt']);
  const corrected = scripts.find(asset => asset.id === indexed.id);
  assert.ok(corrected);
  assert.equal(corrected.role, undefined);
  assert.match(corrected.mimeType ?? '', /subrip/);
  assert.deepEqual(await store.listProjectAssets(project.id, { kind: 'image' }), []);
});

test('asset URLs use the current project and API base exactly once', () => {
  const expected = `/api/opentv/projects/new%20id/assets/file?path=${encodeURIComponent(relativePath)}`;
  for (const asset of [
    relativePath,
    expected,
    { relativePath, url: '/api/projects/new%20id/assets/file?path=stale' },
    { relativePath: '', url: expected + '&v=2#preview' },
    { relativePath: '', url: expected + '#preview' },
  ]) {
    assert.equal(buildAssetUrl('new id', asset, '/api/opentv'), expected);
  }
  assert.equal(buildAssetUrl('new', { relativePath: '', url: legacyUrl }), legacyUrl);
  for (const url of [...external, 'https://example.org/api/projects/p/assets/file?path=a']) {
    assert.equal(buildAssetUrl(null, { relativePath, url }), url);
    assert.equal(buildAssetUrl('new', url), url);
  }
});

function imageNode(ref: AssetRef): CanvasNode {
  return {
    id: 'image', type: 'image', position: { x: 0, y: 0 },
    data: {
      label: 'Image', nodeType: 'image', status: 'completed',
      inputAssets: [ref, ...external.map((url) => ({ ...ref, url }))],
      outputAssets: [ref],
      takeHistory: [{ id: 'take', createdAt: ref.createdAt, prompt: '', outputAssets: [ref] }],
    },
  };
}

test('local URLs stay out of project and index writes, including legacy edits and zip round trips', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-asset-urls-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new ProjectStore(root);
  const ref: AssetRef = {
    id: 'ref', relativePath, url: legacyUrl, kind: 'image', name: 'image', createdAt: new Date().toISOString(),
  };
  const { project, canvas } = await store.createProject({ name: 'Example', initialNodes: [imageNode(ref)] });
  const file = project.canvases[0].file;
  const canvasPath = path.join(project.rootDir, file);
  const indexPath = path.join(project.rootDir, 'assets-index.json');
  assert.doesNotMatch(await readFile(canvasPath, 'utf8'), /\/api\//);
  const asset = await store.saveAssetBuffer(project.id, { filename: 'image.png', buffer: Buffer.from('image') });
  assert.equal(asset.url, buildAssetUrl(project.id, asset.relativePath));
  assert.doesNotMatch(await readFile(indexPath, 'utf8'), /\/api\//);
  const copy = await store.importAssetFile(project.id, path.join(project.rootDir, asset.relativePath), {
    filename: 'copy.png',
  });
  assert.doesNotMatch(await readFile(indexPath, 'utf8'), /\/api\//);

  // Simulate an old project before its first save, including a URL-only reference.
  const old = { ...asset, url: asset.url + '&cache=1#preview' };
  const oldCanvas = JSON.stringify({ ...canvas, nodes: [imageNode({ ...old, relativePath: '' })] });
  const oldIndex = JSON.stringify({
    [asset.relativePath]: { ...old, url: buildAssetUrl('stale-id', asset.relativePath) },
    [copy.relativePath]: { ...copy, url: external[1] },
  });
  await writeFile(canvasPath, oldCanvas);
  await writeFile(indexPath, oldIndex);
  const reopened = new ProjectStore(root);
  const loaded = await reopened.getCanvas(project.id);
  assert.equal(loaded.nodes[0].data.outputAssets![0].relativePath, asset.relativePath);
  assert.equal(loaded.nodes[0].data.outputAssets![0].url, undefined);
  const items = await reopened.listProjectAssets(project.id);
  assert.equal(items.find((a) => a.id === asset.id)?.url, asset.url);
  assert.equal(items.find((a) => a.id === copy.id)?.url, external[1]);

  const { buffer } = await exportProjectZip(reopened, project.id);
  const zip = await JSZip.loadAsync(buffer);
  for (const name of [file, 'assets-index.json']) {
    const raw = await zip.file('example/' + name)!.async('string');
    assert.doesNotMatch(raw, /"url":\s*"\/api\//);
    assert.equal(JSON.parse(raw).schemaVersion, 1);
  }
  assert.equal(await readFile(canvasPath, 'utf8'), oldCanvas);
  await reopened.updateCanvas(project.id, canvas.id, { name: 'Saved' }, { expectedRevision: loaded.revision });
  await reopened.registerExistingAsset(project.id, copy.relativePath);
  const saved = await new ProjectStore(root).getCanvas(project.id);
  assert.equal(saved.nodes[0].data.outputAssets![0].relativePath, asset.relativePath);
  assert.equal(JSON.parse(await readFile(indexPath, 'utf8'))[asset.relativePath].id, asset.id);
  assert.doesNotMatch(await readFile(canvasPath, 'utf8'), /\/api\//);
  assert.doesNotMatch(await readFile(indexPath, 'utf8'), /\/api\//);

  zip.file('example/' + file, oldCanvas);
  zip.file('example/assets-index.json', oldIndex);
  for (const archive of [buffer, await zip.generateAsync({ type: 'nodebuffer' })]) {
    const imported = await importProjectZip(store, archive);
    const { id, rootDir } = imported.project;
    assert.notEqual(id, project.id);
    const data = imported.canvas.nodes[0].data;
    assert.deepEqual(data.inputAssets!.slice(1).map((a) => a.url), external);
    assert.equal(data.takeHistory![0].outputAssets![0].relativePath, asset.relativePath);
    assert.equal(buildAssetUrl(id, data.outputAssets![0]), buildAssetUrl(id, asset.relativePath));
    assert.equal(await readFile(path.join(rootDir, asset.relativePath), 'utf8'), 'image');
    assert.doesNotMatch(await readFile(path.join(rootDir, file), 'utf8'), /\/api\//);
    const index = await readFile(path.join(rootDir, 'assets-index.json'), 'utf8');
    assert.doesNotMatch(index, /\/api\//);
    assert.equal(JSON.parse(index)[asset.relativePath].sourceProjectId, undefined);
    assert.equal(JSON.parse(index)[copy.relativePath].url, external[1]);
  }
});

test('invalid local paths cannot be recovered as files or external links', () => {
  const unsafe = [
    '', '/abs/secret.mp4', 'C:/movie.mp4', 'C:movie.mp4', 'assets\\images\\still.png',
    'assets/./still.png', '../../project.json', 'assets//still.png', 'assets/bad\0name',
    'https://example.org/a.png', 'data:text/plain,hello', 'blob:example',
  ];
  for (const value of unsafe) {
    assert.equal(isSafeRelativeAssetPath(value), false);
    assert.equal(buildAssetUrl('p', { relativePath: value }), '');
    const ref: AssetRef = {
      id: 'bad', name: 'image', kind: 'image', createdAt: '', relativePath: '',
      url: '/api/projects/p/assets/file?version=1&path=' + encodeURIComponent(value),
    };
    assert.equal(buildAssetUrl('p', ref), '');
    assert.equal(storedAsset(ref, 'p').relativePath, '');
    assert.equal(storedAsset(ref, 'p').url, undefined);
  }
});

test('legacy references keep their owner while new project copies survive source removal', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-copy-'));
  const handle = await createServer({
    projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
    templatesPath: path.join(root, 'templates.json'), enableWatcher: false,
  });
  t.after(async () => {
    await handle.close();
    await rm(root, { recursive: true, force: true });
  });
  const { store, app } = handle;
  const { project: source } = await store.createProject({ name: 'Source' });
  const asset = await store.saveAssetBuffer(source.id, { filename: 'ref.png', buffer: Buffer.from('pixels') });
  const { project, canvas } = await store.createProject({ name: 'Target', initialNodes: [imageNode(asset)] });
  const duplicate = await store.duplicateCanvas(project.id, canvas.id);
  const saved = await store.getCanvas(project.id, duplicate.id);
  const legacy = saved.nodes[0].data.outputAssets![0];
  assert.equal(legacy.url, undefined);
  assert.equal(legacy.sourceProjectId, source.id);
  assert.equal(await (await app.request(buildAssetUrl(project.id, legacy))).text(), 'pixels');

  const response = await app.request(`/api/projects/${project.id}/assets/copy?wait=1`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceProjectId: source.id, relativePath: asset.relativePath }),
  });
  assert.equal(response.status, 201);
  const { asset: copy } = await response.json();
  assert.equal(copy.projectId, project.id);
  assert.notEqual(copy.id, asset.id);
  await store.updateCanvas(project.id, canvas.id, { nodes: [imageNode(copy)] });
  await store.deleteAsset(source.id, asset.relativePath);
  const imported = await importProjectZip(store, (await exportProjectZip(store, project.id)).buffer);
  const local = (await store.getCanvas(imported.project.id, canvas.id)).nodes[0].data.outputAssets![0];
  assert.equal(local.sourceProjectId, undefined);
  assert.equal(await (await app.request(buildAssetUrl(imported.project.id, local))).text(), 'pixels');
  const linked = imported.canvas.nodes[0].data.outputAssets![0];
  assert.equal(buildAssetUrl(imported.project.id, linked), asset.url);
});

test('session attachments, camera captures and templates store paths through legacy ZIP import', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-sessions-'));
  const templatesPath = path.join(root, 'templates.json');
  const handle = await createServer({
    projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
    templatesPath, enableWatcher: false,
  });
  t.after(async () => {
    await handle.close();
    await rm(root, { recursive: true, force: true });
  });
  const { store, app, agentRuntime, templateStore } = handle;
  const { project, canvas } = await store.createProject({ name: 'Example' });
  const asset = await store.saveAssetBuffer(project.id, { filename: 'ref.png', buffer: Buffer.from('image') });
  const stage: CanvasNode = {
    id: 'stage', type: 'stage3d', position: { x: 0, y: 0 },
    data: {
      label: 'Stage', nodeType: 'stage3d', status: 'completed',
      stage3d: { actors: [], cameras: [{
        id: 'camera', label: 'View', position: [1, 2, 3], target: [0, 0, 0], lastCaptureUrl: asset.url,
      }] },
    },
  };
  const saved = await store.updateCanvas(project.id, canvas.id, { nodes: [stage] });
  const camera = saved.nodes[0].data.stage3d!.cameras[0];
  assert.equal(camera.lastCapturePath, asset.relativePath);
  assert.equal(camera.lastCaptureUrl, undefined);
  await templateStore.saveTemplate({ name: 'Scene', nodes: [stage, imageNode(asset)], edges: [] });
  assert.doesNotMatch(await readFile(templatesPath, 'utf8'), /\/api\//);

  await t.test('legacy tool previews omit the deployment prefix', async t => {
    const previous = process.env.OPENTV_PI_AGENT;
    process.env.OPENTV_PI_AGENT = '0';
    t.after(() => {
      if (previous === undefined) delete process.env.OPENTV_PI_AGENT;
      else process.env.OPENTV_PI_AGENT = previous;
    });
    // Tool output previews are truncated JSON persisted in the session and sent over SSE.
    const native = await agentRuntime.createSession(project.id, { agentId: 'opentv-native' });
    t.mock.method(handle.providers, 'listModels', async () => []);
    const model = { modelId: 'offline', providerId: 'fixture', estimatedCostUsd: 0 };
    const generate = t.mock.method(handle.providers, 'generateText', async () => ({ ...model, content: 'Done', toolCalls: [] }));
    generate.mock.mockImplementationOnce(async () => ({
      ...model, content: '',
      toolCalls: [{
        id: 'import', type: 'function' as const,
        function: { name: 'import_asset', arguments: JSON.stringify({ assetRelativePath: asset.relativePath }) },
      }],
    }));
    const turn = await agentRuntime.sendMessage(project.id, native.id, { content: 'Import' });
    const tool = turn.messages.at(-1)?.toolCalls?.[0];
    assert.equal(tool?.status, 'completed');
    const preview = turn.messages.find(message => message.toolEvent?.callId === tool.id)?.toolEvent?.outputPreview;
    assert.ok(preview && preview.includes(asset.relativePath));
    assert.doesNotMatch(preview, /\/api\//);
    assert.doesNotMatch(tool.resultSummary ?? '', /\/api\//);
    const callsBeforeAttachment = generate.mock.callCount();
    const legacy = await agentRuntime.createSession(project.id, { agentId: 'opentv-native' });
    await agentRuntime.sendMessage(project.id, legacy.id, { content: 'Attachment', attachments: [asset] });
    assert.equal(generate.mock.callCount(), callsBeforeAttachment + 1);
  });
  await stubAgentReply(t, 'Offline reply');
  const session = await agentRuntime.createSession(project.id, { agentId: 'opentv-native' });
  const file = `sessions/${session.id}.json`;
  const runtimeFile = path.join(project.rootDir, 'agent', file);
  const attachments = [asset, { ...asset, url: external[1] }];
  const response = await app.request(`/api/projects/${project.id}/agent/sessions/${session.id}/messages?wait=1`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content: 'Attachment', attachments }),
  });
  assert.equal(response.status, 200);
  const savedSession = JSON.parse(await readFile(runtimeFile, 'utf8'));
  assert.equal(savedSession.messages[0].attachments[0].url, undefined);
  assert.equal(savedSession.messages[0].attachments[1].url, external[1]);
  savedSession.messages[0].attachments = attachments;
  savedSession.billing = { code: 'insufficient_balance', rechargeUrl: 'https://billing.open-design.ai/plans?ref=private' };
  savedSession.turnError = { code: 'insufficient_balance', details: savedSession.billing };
  savedSession.messages[0].toolCalls = [{ arguments: { filePath: '/custom/private clip.png' } }];
  const raw = JSON.stringify(savedSession);
  await writeFile(runtimeFile, raw);
  const missing = JSON.stringify({ id: 'missing', projectId: project.id, billing: savedSession.billing });
  await writeFile(path.join(project.rootDir, 'sessions/missing.json'), missing);
  await writeFile(path.join(project.rootDir, 'sessions/invalid.json'), '[]');
  const { buffer } = await exportProjectZip(store, project.id, 'backup-with-sessions');
  const zip = await JSZip.loadAsync(buffer);
  assert.equal(zip.file('example/sessions/invalid.json'), null);
  assert.equal(JSON.parse(await zip.file('example/sessions/missing.json')!.async('string')).billing, undefined);
  const archived = await zip.file('example/' + file)!.async('string');
  assert.doesNotMatch(archived, /\/api\//);
  assert.equal(JSON.parse(archived).billing, undefined);
  assert.equal(JSON.parse(archived).turnError, undefined);
  const message = JSON.parse(archived).messages[0];
  assert.equal(message.toolCalls[0].arguments.filePath, '[local]');
  assert.equal(message.attachments[0].relativePath, asset.relativePath);
  assert.equal(message.attachments[1].url, external[1]);
  assert.equal(await readFile(runtimeFile, 'utf8'), raw);
  zip.file('example/' + file, raw);
  zip.file('example/sessions/missing.json', missing);
  for (const archive of [buffer, await zip.generateAsync({ type: 'nodebuffer' })]) {
    const imported = await importProjectZip(store, archive);
    const restored = JSON.parse(await readFile(path.join(imported.project.rootDir, 'sessions/missing.json'), 'utf8'));
    assert.equal(restored.billing, undefined);
    assert.equal(restored.projectId, imported.project.id);
    const next = await agentRuntime.getSession(imported.project.id, session.id);
    assert.equal(next?.projectId, imported.project.id);
    const refs = next!.messages[0].attachments!;
    assert.equal(refs[0].url, undefined);
    assert.equal(buildAssetUrl(imported.project.id, refs[0]), buildAssetUrl(imported.project.id, asset.relativePath));
    assert.equal(refs[1].url, external[1]);
  }
});

test('OPEND-7232: video recovery stays local and project responses omit private receipt fields', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-video-orders-'));
  const studio = await createServer({
    projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
    templatesPath: path.join(root, 'templates.json'), enableWatcher: false, writeRuntimeState: false,
  });
  t.after(async () => {
    await studio.close();
    await rm(root, { recursive: true, force: true });
  });
  const { store, app } = studio;
  const { project, canvas } = await store.createProject({ name: 'Example' });
  const order = {
    id: 'job-example', taskId: 'remote-video', taskUrl: 'https://example.test/private-task', workspaceId: 'ws_original', canvasId: canvas.id,
    nodeId: 'clip', status: 'pending' as const, accountHash: 'private-account', completionDigest: 'private-operation',
    take: { id: 'original-take', createdAt: project.createdAt, prompt: 'order prompt' },
  };
  await store.addNode(project.id, canvas.id, {
    id: order.nodeId, type: 'video', data: { label: 'Clip', status: 'waiting', lastJobId: order.id },
  });
  await store.addProjectCost(project.id, 0, order);
  for (const route of ['/api/projects', '/api/projects/' + project.id]) {
    const response = await app.request(route);
    assert.equal(response.status, 200);
    const data = await response.text();
    assert.doesNotMatch(data, /accountHash|completionDigest|taskUrl|private-task|private-account|private-operation|order prompt/);
    const body = JSON.parse(data);
    const [visible] = (body.project ?? body.projects[0]).videoOrders;
    assert.equal(visible.taskId, order.taskId);
    assert.equal(visible.workspaceId, order.workspaceId);
  }

  const { buffer } = await exportProjectZip(store, project.id);
  const zip = await JSZip.loadAsync(buffer);
  const metadata = JSON.parse(await zip.file('example/project.json')!.async('string'));
  assert.ok(!('videoOrders' in metadata));
  // Also exercise an older or external bundle that still has the original receipts.
  zip.file('example/project.json', JSON.stringify({ ...metadata, videoOrders: [order] }));
  for (const archive of [buffer, await zip.generateAsync({ type: 'nodebuffer' })]) {
    const imported = await importProjectZip(store, archive);
    assert.ok(!('videoOrders' in imported.project));
    const clip = imported.canvas!.nodes.find(node => node.id === order.nodeId)!;
    assert.equal(clip.data.status, 'idle');
    assert.equal(clip.data.lastJobId, undefined);
    assert.ok(!('videoOrders' in await store.getProject(imported.project.id)));
  }
  assert.deepEqual((await store.getProject(project.id)).videoOrders, [order]);
});

test('preview downloads preserve media extensions and restrict native saves to standalone project files', () => {
  for (const name of ['portrait.png', 'photo.JPG', 'poster.webp', 'clip.mov', 'final.mp4']) {
    const ext = name.split('.')[1].toLowerCase();
    const file = 'assets/' + name;
    const url = buildAssetUrl('project', file);
    assert.deepEqual(projectMediaFile(url + '&retry=1#frame'), { extension: ext, standalone: true });
    assert.deepEqual(projectMediaFile(buildAssetUrl('project', file, '/hosted')), { extension: ext, standalone: false });
    assert.equal(mediaFilename(name, ext), name);
    assert.equal(mediaFilename('Clip', ext), 'Clip.' + ext);
    assert.equal(projectMediaFile(url.replace('/file?', '/thumb?')), undefined);
    assert.equal(projectMediaFile('https://example.invalid' + url), undefined);
  }
  assert.equal(projectMediaFile(buildAssetUrl('project', 'notes.txt')), undefined);
  assert.equal(projectMediaFile('/static/cover.jpg'), undefined);
});
