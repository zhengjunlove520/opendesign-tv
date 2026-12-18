import { BRAND } from '../shared/brand.ts';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { createServer } from '../server/index.ts';
import { ffmpegMedia } from '../server/media/ffmpeg.ts';
import { TurnGuard } from '../server/agents/turn-guard.ts';
import { createOpenTvAgentTools } from '../server/agents/pi-tools.ts';
import { callOpenTvMcpTool, readMcpResourceByUri } from '../server/mcp/tools.ts';
import { hostedApiPrefix } from '../shared/api-prefix.ts';
import { findCuratedModel } from '../shared/model-presets.ts';
import { NodeValidationError } from '../shared/node-validation.ts';
import type { AssetRef, CanvasNode } from '../shared/types.ts';
import { makeValidPng } from './fixtures/media.ts';

const owner = { 'x-account': 'alice', 'x-workspace': 'studio' };
const otherAccount = { ...owner, 'x-account': 'bob' };
const otherWorkspace = { ...owner, 'x-workspace': 'personal' };

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-source-access-'));
  const handle = await createServer({
    projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
    enableWatcher: false, writeRuntimeState: false,
    canAccessProject: (req, id) => id === 'destination' ||
      (req.headers.get('x-account') === 'alice' && req.headers.get('x-workspace') === 'studio'),
  });
  t.after(async () => {
    await handle.close();
    await rm(root, { recursive: true, force: true });
  });
  const { app, store, providers, executor } = handle;
  const { project, canvas } = await store.createProject({ id: 'destination', name: 'Edit' });
  const { project: source } = await store.createProject({ id: 'source', name: 'Private footage' });
  const image = await store.saveAssetBuffer(source.id, {
    filename: 'portrait.png', kind: 'image', buffer: makeValidPng(37, 59, 1),
  });
  const ref: AssetRef = {
    id: image.id, kind: 'image', name: image.name, relativePath: image.relativePath,
    createdAt: image.createdAt, sourceProjectId: source.id,
  };
  const model = findCuratedModel('google/nano-banana-3/text-to-image')!;
  const provider = { id: 'atlascloud', kind: 'atlascloud', name: 'Mock', enabled: true, hasApiKey: true };
  t.mock.method(providers, 'listModelsWithWarnings', async () => ({ models: [model], warnings: [] }));
  t.mock.method(providers, 'resolveModel', async () => ({ model, provider }));
  t.mock.method(providers, 'listProviders', async () => [provider]);
  t.mock.method(providers, 'generateImage', async () => ({
    modelId: model.id, providerId: provider.id, estimatedCostUsd: 0,
    outputs: [{ buffer: makeValidPng(21, 30, 2), mimeType: 'image/png' }],
  }));
  const node: CanvasNode = {
    id: 'shot', type: 'image', position: { x: 0, y: 0 },
    data: {
      label: 'Shot', nodeType: 'image', status: 'completed', prompt: 'shot',
      providerId: provider.id, model: model.id, mode: 'text-to-image',
      outputAssets: [ref], activeTakeIndex: 0,
      takeHistory: [{ id: 'v1', createdAt: ref.createdAt, modelId: model.id, providerId: provider.id,
        prompt: 'shot', outputAssets: [ref], inputFingerprint: 'legacy' }],
    },
  };
  const save = () => store.updateCanvas(project.id, canvas.id, { nodes: [node] });
  const post = (route: string, headers: typeof owner, body: object = {}) =>
    app.request(`${hostedApiPrefix}/projects/${project.id}/canvases/${canvas.id}/${route}`, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  const resolve = t.mock.method(store, 'resolveAssetAbsolutePath');
  const reads = () => resolve.mock.calls.filter(call => call.arguments[0] === source.id).length;
  const deps = { projectStore: store, executor, providers };
  const args = { projectId: project.id, canvasId: canvas.id, nodeId: node.id };
  return { ...handle, post, save, node, ref, source, project, canvas, reads, deps, args };
}

test('review and both confirmation routes treat unauthorized inputs as missing before resolving paths', async t => {
  const { node, ref, save, post, reads } = await fixture(t);
  node.data.inputAssets = [ref];
  const scope = { nodeIds: [node.id], expectedRevision: (await save()).revision };
  const review = await post('run-review', owner, scope);
  assert.equal(review.status, 200);
  const confirmation = { signature: (await review.json()).signature, selections: {} };
  const before = reads();
  assert.ok(before > 0);
  for (const headers of [otherAccount, otherWorkspace]) {
    for (const [route, body] of [
      ['run-review', scope], ['run?wait=1', { ...scope, confirmation }],
      ['nodes/shot/run?wait=1', { expectedRevision: scope.expectedRevision, confirmation }],
    ] as const) {
      const response = await post(route, headers, body);
      assert.equal(response.status, 400, route);
      assert.equal((await response.json()).reason, 'media_input_missing', route);
      assert.equal(reads(), before, route);
    }
  }
  ref.sourceProjectId += ' ';
  const invalid = await post('run-review', owner, { ...scope, expectedRevision: (await save()).revision });
  assert.equal((await invalid.json()).reason, 'media_input_missing');
  assert.equal(reads(), before);
});

test('review skips inaccessible completed outputs and execution never backfills a forbidden take digest', async t => {
  const { node, save, post, reads, store, project, canvas } = await fixture(t);
  const scope = { nodeIds: [node.id], expectedRevision: (await save()).revision };
  const review = await post('run-review', otherAccount, scope);
  assert.equal((await review.json()).rows[0].state, 'run');
  assert.equal(reads(), 0);
  const result = await post('nodes/shot/run?wait=1', otherWorkspace, { expectedRevision: scope.expectedRevision });
  assert.equal(result.status, 200, await result.text());
  const takes = (await store.getCanvas(project.id, canvas.id)).nodes[0].data.takeHistory!;
  assert.ok(takes[1].outputDigest);
  assert.equal(takes[0].outputDigest, undefined);
  assert.equal(reads(), 0);
});

for (const via of ['HTTP', 'MCP']) {
  test(via + ' take selection only probes dimensions in authorized source projects', async t => {
    const { save, post, reads, args, deps, source, node } = await fixture(t);
    await save();
    for (const allowed of [false, true]) {
      const result = via === 'HTTP'
        ? await (await post('nodes/shot/takes/0', allowed ? owner : otherWorkspace)).json()
        : (await callOpenTvMcpTool('opentv_update_node', { ...args, activeTakeIndex: 0 }, {
          ...deps, canAccessProject: id => allowed || id !== source.id,
        })).structuredContent;
      const selected = result?.node as typeof node;
      assert.equal(selected.data.outputAssets![0].width, allowed ? 1 : undefined);
      assert.equal(reads(), allowed ? 1 : 0);
    }
  });
}

for (const via of ['native', 'MCP', 'Studio turn']) {
  test(via + ' single-project runs return actionable cross-project guidance without probing the source', async t => {
    const { node, ref, save, reads, agentRuntime, args, deps } = await fixture(t);
    node.data.inputAssets = [ref];
    const saved = await save();
    const session = await agentRuntime.createSession(args.projectId, { canvasId: args.canvasId, mode: 'auto' });
    const check = (reason: unknown, message: string) => {
      assert.equal(reason, 'media_input_cross_project');
      assert.ok(message.includes(BRAND.displayName));
      assert.match(message, /跨项目.*复制到当前项目/);
      assert.match(message, /another project.*copy.*current project/i);
      assert.doesNotMatch(message, /损坏|corrupt/i);
    };
    for (const [tool, input] of [['run_node', { nodeId: node.id }], ['run_workflow', { nodeIds: [node.id] }]] as const) {
      if (via === 'native') {
        await assert.rejects(agentRuntime.executeNativeTool(session, tool, input), error => {
          assert.ok(error instanceof NodeValidationError);
          check(error.code, error.message);
          return true;
        });
      } else {
        const result = await callOpenTvMcpTool('opentv_' + tool, { ...args, ...input }, {
          ...deps, canAccessProject: () => true,
          ...(via === 'MCP' ? { projectScope: { id: args.projectId, writeArchive: async () => '' } } : {
            turn: new TurnGuard({
              ...args, mode: 'auto', revision: saved.revision!, selectedNodeIds: [node.id],
              initialNodeIds: [node.id], requiredProviderIds: {},
            }, 'Run this shot'),
          }),
        });
        assert.equal(result.isError, true);
        assert.equal(result.structuredContent?.code, 'node_validation_error');
        check(result.structuredContent?.reason, result.content[0].text);
      }
      assert.equal(reads(), 0);
    }
  });
}

test('hosted project, asset, usage and remake listings filter sources before loading their content', async t => {
  const { app, source, ref, store, agentRuntime } = await fixture(t);
  await agentRuntime.createSession(source.id, { canvasId: source.activeCanvasId, mode: 'auto' });
  const list = t.mock.method(store, 'listProjectAssets');
  for (const route of [hostedApiPrefix + '/projects', '/api/assets', '/api/analytics/usage', '/api/agent/tasks', '/api/remake/library']) {
    const response = await app.request(route, { headers: otherWorkspace });
    assert.equal(response.status, 200);
    assert.doesNotMatch(await response.text(), /Private footage|portrait-/, route);
  }
  assert.ok(!list.mock.calls.some(call => call.arguments[0] === source.id));
  const [visible, hidden] = await Promise.all([owner, otherAccount].map(async headers =>
    (await app.request('/api/assets', { headers })).text()));
  assert.ok(visible.includes(ref.relativePath));
  assert.ok(!hidden.includes(ref.relativePath));
});

test('MCP lists, direct reads and current-canvas fallbacks respect the request scope', async t => {
  const { deps, source, project } = await fixture(t);
  const restricted = { ...deps, canAccessProject: (id: string) => id === project.id, state: { currentProjectId: source.id } };
  const listed = await callOpenTvMcpTool('opentv_list_projects', {}, restricted);
  assert.equal(listed.structuredContent?.totalCount, 1);
  const read = await callOpenTvMcpTool('opentv_get_canvas', { projectId: source.id }, restricted);
  assert.equal(read.isError, true);
  const current = await readMcpResourceByUri('opentv://project/current/canvas', restricted);
  assert.equal(JSON.parse(current!.text).project.id, project.id);
});

test('embedded MCP preserves the validation reason for the agent', async t => {
  const { deps, node, ref, args, save } = await fixture(t);
  node.data.inputAssets = [ref];
  await save();
  const tool = createOpenTvAgentTools(deps).find(tool => tool.name === 'opentv_run_node')!;
  const result = await tool.execute({ nodeId: node.id }, { ...args, mode: 'auto', confirm: async () => true });
  assert.equal(result.isError, true);
  const part = result.content[0];
  assert.ok(part.type === 'text');
  assert.equal(JSON.parse(part.text).reason, 'media_input_cross_project');
});

test('hosted MCP does not expose inaccessible jobs or cancel them', async t => {
  const { deps, source, executor } = await fixture(t);
  const restricted = { ...deps, canAccessProject: (id: string) => id !== source.id };
  const job = { projectId: source.id, id: 'job', status: 'running' };
  t.mock.method(executor, 'getJob', () => job);
  t.mock.method(executor, 'listJobs', () => [job]);
  const cancel = t.mock.method(executor, 'cancelJob', () => true);
  for (const name of ['opentv_list_jobs', 'opentv_get_job', 'opentv_cancel_job']) {
    const result = await callOpenTvMcpTool(name, { jobId: job.id }, restricted);
    assert.doesNotMatch(JSON.stringify(result), /"projectId"/);
  }
  assert.equal(cancel.mock.callCount(), 0);
});

test('hosted MCP and HTTP cannot reopen a hidden project by linking its local folder', async t => {
  const { deps, source, app } = await fixture(t);
  const body = { rootDir: source.rootDir, name: 'Link' };
  const result = await callOpenTvMcpTool('opentv_open_project', body, { ...deps, canAccessProject: () => false });
  assert.equal(result.isError, true);
  const response = await app.request('/api/projects', {
    method: 'POST', headers: { ...otherAccount, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(response.status, 404);
});

test('legacy path lists cannot bypass hosted source access before audio alignment', async t => {
  const { source, ref, post } = await fixture(t);
  const align = t.mock.method(ffmpegMedia, 'alignSequentialAudioTracks', async () => []);
  for (const paths of [
    { clipPaths: [path.join(source.rootDir, ref.relativePath)], audioPaths: [] },
    { clipPaths: ['assets/clip.mp4'], audioPaths: [path.join(source.rootDir, 'assets/song.wav')] },
  ]) {
    const result = await post('stitch?wait=1', otherAccount, paths);
    assert.equal(align.mock.callCount(), 0);
    assert.ok(result.status >= 400);
  }
});

test('hosted and single-project MCP cannot read server-local paths as external inputs', async t => {
  const { deps, source, ref, args } = await fixture(t);
  const filePath = path.join(source.rootDir, ref.relativePath);
  for (const access of [
    { canAccessProject: (id: string) => id !== source.id },
    { projectScope: { id: args.projectId, writeArchive: async () => '' } },
  ]) {
    for (const [name, input] of [
      ['opentv_inspect_media', { filePath }],
      ['opentv_import_asset', { ...args, sourcePath: filePath }],
    ] as const) {
      const result = await callOpenTvMcpTool(name, input, { ...deps, ...access });
      assert.equal(result.isError, true);
      assert.doesNotMatch(JSON.stringify(result), /portrait/);
    }
  }
});

test('unscoped hosted runs report missing inputs without revealing source details', async t => {
  const { node, ref, save, args, deps, reads } = await fixture(t);
  node.data.inputAssets = [ref];
  await save();
  const result = await callOpenTvMcpTool('opentv_run_node', args, {
    ...deps, canAccessProject: id => id === args.projectId,
  });
  assert.equal(result.structuredContent?.reason, 'media_input_missing');
  assert.doesNotMatch(result.content[0].text, /Private footage|cross.project|跨项目/i);
  assert.equal(reads(), 0);
});
