import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { clearAgentDiscoveryCache, discoverLocalAgents, inspectLocalAgent, waitForAgentDiscoveryIdle } from '../server/agents/discovery.ts';
import { AgentRuntime } from '../server/agents/runtime.ts';
import { ProjectStore } from '../server/projects/store.ts';
import { ProviderService } from '../server/providers/store.ts';

const posix = { skip: process.platform === 'win32' };
async function fixture(t: TestContext, agent: string, script: string, bin = process.execPath) {
  const dir = await mkdtemp(join(tmpdir(), 'opentv-oneshot-'));
  const original = process.env;
  t.after(async () => {
    await waitForAgentDiscoveryIdle();
    process.env = original;
    clearAgentDiscoveryCache();
    await rm(dir, { recursive: true, force: true });
  });
  process.env = { HOME: dir, PATH: dir, HERMES_HOME: dir, OPENTV_HOME: dir, OPENTV_TELEMETRY: '0' };
  await writeFile(join(dir, agent), '#!' + bin + '\n' + script, { mode: 0o700 });
  clearAgentDiscoveryCache();
  const projectStore = new ProjectStore(dir);
  const providers = new ProviderService(join(dir, 'settings.json'));
  const { project } = await projectStore.createProject({ name: 'Fixture' });
  return { dir, runtime: new AgentRuntime({ projectStore, providers }), projectId: project.id };
}

test('Hermes discovery retains the major version before the release date', posix, async t => {
  await fixture(t, 'hermes', 'echo "$VERSION"', '/bin/sh');
  const discovered = await discoverLocalAgents({ refresh: true });
  const unchecked = discovered.find(a => a.id === 'hermes');
  assert.equal(unchecked?.installed, true);
  assert.equal(unchecked?.probeState, 'unchecked');
  assert.equal(unchecked?.version, undefined);
  for (const version of ['v0.14.0', '1.2.3']) {
    process.env.VERSION = 'Hermes Agent ' + version + ' (2026.5.16)';
    const inspected = await inspectLocalAgent('hermes');
    assert.equal(inspected.version, version.replace(/^v/, ''));
  }
});

test('Hermes reads the current instance from its profile on every turn', posix, async t => {
  const hits: string[] = [];
  async function instance(response: string) {
    const server = createServer((req, res) => {
      hits.push(response);
      res.end(response);
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.close(); });
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    return 'http://127.0.0.1:' + address.port + '/mcp';
  }
  const stale = await instance('Project not found');
  const current = await instance('current canvas');
  const { dir, runtime, projectId } = await fixture(t, 'hermes', `
if (!process.argv.includes('-z')) process.exit(0);
const yaml = require(${JSON.stringify(createRequire(import.meta.url).resolve('yaml'))});
const config = yaml.parse(require('node:fs').readFileSync(process.env.HERMES_HOME + '/config.yaml', 'utf8'));
const url = config.mcp_servers.opentv.url;
fetch(url).then(r => r.text()).then(text => console.log(JSON.stringify({
  text, scoped: url === process.env.OPENTV_MCP_URL && new URL(url).searchParams.has('turn')
})));
`);
  const source = 'mcp_servers:\n  opentv:\n    url: ' + stale + '\n';
  const file = join(dir, 'config.yaml');
  await writeFile(file, source);
  runtime.setMcpUrl(current);
  const session = await runtime.createSession(projectId, { agentId: 'hermes' });
  for (const content of ['get_canvas', 'run_node']) {
    const result = await runtime.sendMessage(projectId, session.id, { content });
    assert.deepEqual(JSON.parse(result.messages.at(-1)!.content), { text: 'current canvas', scoped: true });
  }
  assert.deepEqual(hits, ['current canvas', 'current canvas']);
  assert.equal(await readFile(file, 'utf8'), source);
});

test('DSH saves bare JSON exactly once across reloads, including after streamed deltas', posix, async t => {
  const body = '{"canvasId":"canvas-2-2474","nodeIds":["image","video","editor"]}';
  const { runtime, projectId } = await fixture(t, 'dsh', `
if (process.argv.includes('--help') || !process.argv.includes('--profile')) process.exit(0);
const body = ${JSON.stringify(body)};
console.log('{"type":"heartbeat"}');
console.log('{"type":"tool.result","result":"private tool output"}');
if (process.argv.at(-1).includes('STREAM')) {
  for (const delta of [body.slice(0, 10), body.slice(10)]) console.log(JSON.stringify({type: 'assistant.delta', delta}));
}
process.stdout.write(process.argv.at(-1).includes('STREAM_FINAL') ? JSON.stringify({type: 'final', text: body}) : body);
`);
  for (const content of ['JSON', 'STREAM', 'STREAM_FINAL']) {
    const session = await runtime.createSession(projectId, { agentId: 'dsh' });
    await runtime.sendMessage(projectId, session.id, { content });
    const saved = await runtime.getSession(projectId, session.id);
    assert.deepEqual(saved!.messages.filter(m => m.role === 'assistant').map(m => m.content), [body]);
  }
});
