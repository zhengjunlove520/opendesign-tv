import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { OpenTvTracker } from '../server/tracking.ts';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { callOpenTvMcpTool, createOpenTvMcpServer, createDefaultMcpDeps, OPENTV_MCP_TOOL_MAP } from '../server/mcp/tools.ts';

test('MCP node schemas preserve mixed data records but strip unknown node fields', () => {
  const data = { prompt: 'From node data', width: 640, nested: { enabled: false } };
  for (const name of ['opentv_add_node', 'opentv_update_node']) {
    const { inputShape } = OPENTV_MCP_TOOL_MAP.get(name)!;
    assert.deepEqual(inputShape.data.parse(data), data);
    assert.equal(inputShape.data.parse(undefined), undefined);
    assert.equal(inputShape.data.safeParse(null).success, false);
  }
  const batch = OPENTV_MCP_TOOL_MAP.get('opentv_batch_build_workflow')!;
  const nodes = [{ type: 'image', data }, { type: 'text' }];
  assert.deepEqual(batch.inputShape.nodes.parse([{ ...nodes[0], extra: true }, nodes[1]]), nodes);
});

test('MCP tool errors identify invalid dimensions without coercing strings', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-node-args-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const deps = createDefaultMcpDeps({ projectsRoot: dir, configPath: path.join(dir, 'config.json') });
  const result = await callOpenTvMcpTool('opentv_add_node', {
    projectId: 'p', type: 'image', width: '640',
  }, deps);
  assert.equal(result.isError, true);
  assert.deepEqual(result.structuredContent, { error: result.content[0].text });
  const [issue] = JSON.parse(result.content[0].text);
  assert.equal(issue.code, 'invalid_type');
  assert.deepEqual(issue.path, ['width']);
  assert.ok(issue.message);
});

test('stdio preserves lazy session state across attributed tool calls', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-lazy-session-'));
  const deps = createDefaultMcpDeps({ projectsRoot: dir, configPath: path.join(dir, 'cfg.json'), transport: 'stdio' });
  delete deps.state;
  const { project, canvas } = await deps.projectStore.createProject({ name: 'selected' });
  const server = createOpenTvMcpServer(deps);
  const client = new Client({ name: 'codex-mcp-client', version: '1' });
  t.after(async () => {
    await client.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  const opened = await client.callTool({ name: 'opentv_open_project', arguments: { projectId: project.id } });
  assert.ok(!opened.isError);
  await client.callTool({ name: 'opentv_list_projects', arguments: {} });
  assert.deepEqual(deps.state, { currentProjectId: project.id, currentCanvasId: canvas.id });
});

test('template creation overrides the previous MCP project and global tools do not inherit it', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-template-scope-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const tracker = new OpenTvTracker({ spmA: null });
  const capture = t.mock.method(tracker, 'capture');
  const deps = createDefaultMcpDeps({ projectsRoot: dir, configPath: path.join(dir, 'cfg.json'),
    templatesPath: path.join(dir, 'templates.json'), tracker, transport: 'stdio' });
  const { project } = await deps.projectStore.createProject({ name: 'existing' });
  deps.state = { currentProjectId: project.id };
  const template = await deps.templateStore!.saveTemplate({
    name: 'story', description: 'test', category: 'custom', aspectRatio: '9:16', tags: [],
    nodes: [{ id: 'n1', type: 'text', position: { x: 0, y: 0 },
      data: { label: 'text', nodeType: 'text', status: 'idle', prompt: 'test' } }],
    edges: [],
  });
  const created = await callOpenTvMcpTool('opentv_instantiate_template', { templateId: template.id }, deps);
  assert.ok(!created.isError);
  const id = (created.structuredContent!.project as { id: string }).id;
  assert.notEqual(id, project.id);
  await callOpenTvMcpTool('opentv_list_jobs', {}, deps);
  await callOpenTvMcpTool('opentv_build_3d_sculta', {}, deps);
  const calls = capture.mock.calls.filter(c => c.arguments[0] === 'tool_call_finished');
  assert.deepEqual(calls.map(c => c.arguments[1]?.work_id), [id, 'none', id]);
  assert.equal(capture.mock.calls.find(c => c.arguments[0] === 'work_created')?.arguments[1]?.work_id, id);
});
