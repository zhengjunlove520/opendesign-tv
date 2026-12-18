import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setLocalAgentTextRunnerForTests } from '../server/providers/local-agent-text.ts';
import { createServer } from './fixtures/server.ts';

test('character extraction uses the clicked director or script text model and never fakes a failed local response', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'opentv-extract-'));
  const configPath = path.join(root, 'config.json');
  await writeFile(configPath, JSON.stringify({ providers: [] }));
  const handle = await createServer({ projectsDir: path.join(root, 'projects'), configPath,
    templatesPath: path.join(root, 'templates.json'), enableWatcher: false });
  t.after(async () => {
    setLocalAgentTextRunnerForTests(null);
    await handle.close();
    await rm(root, { recursive: true, force: true });
  });
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network'); });
  const { project, canvas } = await handle.store.createProject({ name: 'Offline cast' });
  for (const [type, agent] of [['director', 'codex'], ['script', 'claude']] as const) {
    await handle.store.addNode(project.id, canvas.id, { id: type, type,
      data: { prompt: 'A pilot', providerId: 'local-agent', model: 'local-agent/' + agent } });
  }
  const calls: string[] = [];
  let reply = 'bad json';
  setLocalAgentTextRunnerForTests(async req => {
    calls.push(req.agentId);
    assert.equal(req.responseFormat?.type, 'json_object');
    assert.match(String(req.messages.at(-1)?.content), /A pilot/);
    return { content: reply, toolCalls: [], modelId: 'local-agent/' + req.agentId, providerId: 'local-agent', estimatedCostUsd: 0 };
  });
  const extract = (sourceNodeId: string) => handle.app.request('/api/projects/' + project.id + '/extract-entities?wait=1', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceNodeId, text: 'A pilot', canvasId: canvas.id, createCharacterNodes: true, createMaterialPresets: false }),
  });
  const invalid = await extract('director');
  assert.equal(invalid.ok, false);
  assert.match(await invalid.text(), /角色数据格式无效/);
  assert.deepEqual(calls, ['codex']);
  assert.equal((await handle.store.getProject(project.id)).entities?.length ?? 0, 0);
  assert.equal((await handle.store.getCanvas(project.id, canvas.id)).nodes.length, 2);
  reply = JSON.stringify({ entities: [{ kind: 'character', name: 'Pilot', visualPrompt: 'A pilot' }] });
  for (const id of ['director', 'script']) {
    const response = await extract(id);
    assert.equal(response.status, 200, (await response.text()).slice(0, 400));
  }
  const saved = await handle.store.getCanvas(project.id, canvas.id);
  const images = saved.nodes.filter(n => n.type === 'image');
  assert.equal(images.length, 1);
  assert.equal(images[0].data.status, 'idle');
  assert.equal(images[0].data.providerId, undefined);
  assert.match(images[0].data.label, /Pilot/);
  for (const id of [images[0].id, 'deleted']) assert.equal((await extract(id)).ok, false);
  assert.deepEqual(calls, ['codex', 'codex', 'claude']);
  assert.equal(network.mock.callCount(), 0);
});
