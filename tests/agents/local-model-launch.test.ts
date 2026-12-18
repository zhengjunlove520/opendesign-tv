import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { agentInvocation, clearAgentDiscoveryCache, discoverLocalAgents, inspectLocalAgent, waitForAgentDiscoveryIdle } from '../../server/agents/discovery.ts';
import { AgentRuntime } from '../../server/agents/runtime.ts';
import { ProjectStore } from '../../server/projects/store.ts';
import { getProviderService, ProviderService } from '../../server/providers/store.ts';

const model = 'gemini-4-neon-high';

async function writeDshShim(dir: string, script: string) {
  const bin = path.join(dir, 'dsh.cmd');
  const target = path.join(dir, 'dsh.cjs');
  await writeFile(bin, '@echo off\r\nnode "%~dp0\\dsh.cjs" %*\r\n');
  await writeFile(target, script);
  return { bin, target };
}

async function fixture(t: TestContext, agentId: 'agy' | 'dsh', script: string) {
  const dir = await mkdtemp(path.join(tmpdir(), 'opentv-launch-'));
  const original = process.env;
  t.after(async () => {
    await waitForAgentDiscoveryIdle();
    process.env = original;
    clearAgentDiscoveryCache();
    await rm(dir, { recursive: true, force: true });
  });
  const config = path.join(dir, 'config.json');
  process.env = { HOME: dir, PATH: dir, OPENTV_CONFIG_PATH: config, OPENTV_TELEMETRY: '0' };
  // Discovery reads the singleton, which otherwise retains the first fixture's deleted config.
  t.mock.property(getProviderService(), 'configPath', config);
  await writeFile(config, JSON.stringify({ settings: { customAgentModels: { dsh: ['other/deepseek-v4.1-flash'] } } }));
  const source = `const args = process.argv.slice(2);\n${script}`;
  if (process.platform === 'win32' && agentId === 'dsh') {
    Object.assign(process.env, { SystemRoot: original.SystemRoot, USERPROFILE: dir, TEMP: dir, TMP: dir });
    await writeDshShim(dir, source);
  } else {
    await writeFile(path.join(dir, agentId), `#!${process.execPath}\n${source}`, { mode: 0o700 });
  }
  clearAgentDiscoveryCache();
  const projectStore = new ProjectStore(dir);
  const { project } = await projectStore.createProject({ name: 'Fixture' });
  const runtime = new AgentRuntime({ projectStore, providers: new ProviderService(config) });
  const send = async (modelId: string, permissionMode: 'auto' | 'on-request' = 'auto', mode: 'auto' | 'plan' | 'canvas-only' = 'auto') => {
    const session = await runtime.createSession(project.id, { agentId, modelId, mode, permissionMode });
    const result = await runtime.sendMessage(project.id, session.id, { content: 'Create two nodes' });
    return result.messages.at(-1)?.content;
  };
  return { send, scenario: (name: string) => writeFile(path.join(dir, 'scenario'), name) };
}

test('DSH cmd shim resolves to Node with literal config and prompt arguments', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'opentv dsh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { bin, target } = await writeDshShim(dir, '');
  for (const args of [
    ['--profile', 'headless', '--dump-config'],
    ['--profile', 'headless', '--patch', path.join(dir, 'model.patch.yml'), 'line one\n"two" & %PATH% | ^!'],
  ]) {
    assert.deepEqual(await agentInvocation(bin, args), { bin: process.execPath, args: [target, ...args] });
  }
});

const launcher = process.platform === 'win32' ? 'a cmd-only PATH' : 'a POSIX executable';
for (const modelId of ['deepseek-v4.1-flash', 'default']) {
  test(`DSH sends a message through ${launcher} with ${modelId}`, async t => {
    const { send } = await fixture(t, 'dsh', `
if (args.includes('--dump-config')) {
  console.log('- id: agent-default-model\\n  config: {provider: opencode-go}');
} else if (args.includes('--profile') && args.at(-1).includes('Create two nodes')) {
  const patch = args.indexOf('--patch');
  if (patch === -1) console.log('default');
  else {
    const [entry] = JSON.parse(require('node:fs').readFileSync(args[patch + 1], 'utf8'));
    console.log(entry.config.provider + '/' + entry.config.model);
  }
}
`);
    assert.equal(await send(modelId), modelId === 'default' ? 'default' : 'opencode-go/deepseek-v4.1-flash');
  });
}

test('DSH preserves the profile provider, accepts explicit routes and leaves Default alone', async t => {
  const { send } = await fixture(t, 'dsh', `
if (args.includes('--dump-config')) {
  console.log('- id: agent-default-model\\n  config: ' + (process.env.PROFILE_CONFIG || '{provider: opencode-go}'));
} else if (args.includes('--patch')) {
  const entries = JSON.parse(require('node:fs').readFileSync(args[args.indexOf('--patch') + 1], 'utf8'));
  const {provider, model} = entries.find(row => row.id === 'agent-default-model').config;
  console.log(provider + '/' + model);
} else if (process.env.MISSING_PROVIDER) {
  console.error('$.provider missing required value');
  process.exitCode = 1;
} else console.log('unpatched');
`);
  assert.equal(await send('deepseek-v4.1-flash'), 'opencode-go/deepseek-v4.1-flash');
  process.env.PROFILE_CONFIG = '{model: old, private: never-display}';
  await assert.rejects(send('deepseek-v4.1-flash'), (error: Error) => {
    assert.equal((error as Error & { code: string }).code, 'dsh_missing_provider');
    assert.match(error.message, /agent-default-model\.provider/);
    assert.doesNotMatch(error.message, /never-display/);
    return true;
  });
  assert.equal(await send('other/deepseek-v4.1-flash'), 'other/deepseek-v4.1-flash');
  assert.equal(await send('default'), 'unpatched');
  process.env.MISSING_PROVIDER = '1';
  await assert.rejects(send('default'), /agent-default-model\.provider/);
});

test('agy negotiates explicit models over ACP and preserves fallback permissions', {
  skip: process.platform === 'win32',
}, async t => {
  const { send, scenario } = await fixture(t, 'agy', `
const fs = require('node:fs');
const scenario = fs.existsSync(__dirname + '/scenario') ? fs.readFileSync(__dirname + '/scenario', 'utf8') : '';
if (args[0] === 'acp') {
  if (args.length !== 1) process.exit(2);
  let selected = 'unchanged';
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line);
    let result = {};
    if (method === 'session/new') {
      result.sessionId = 'fixture';
      if (scenario === 'config') result.configOptions = [{ id: 'route', category: 'model', currentValue: 'old' }];
      else result.models = { currentModelId: scenario === 'current' ? '${model}' : 'old' };
    }
    if (method === 'session/set_model') {
      if (['fallback', 'error', 'auth'].includes(scenario)) {
        console.log(JSON.stringify({ id, error: { code: -32601, message: 'unsupported' } }));
        return;
      }
      selected = params.modelId;
    }
    if (method === 'session/set_config_option') selected = params.configId + '=' + params.value;
    if (method === 'session/prompt') console.log(JSON.stringify({
      method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: selected } } },
    }));
    console.log(JSON.stringify({ jsonrpc: '2.0', id, result }));
  });
} else if (args[0] === '--input-format') {
  fs.readFileSync(0, 'utf8');
  if (scenario === 'error') {
    console.error('flags provided but not defined: -bad\\nUsage of agy:\\nremote-control\\nupdate\\nusage');
    process.exitCode = 2;
  } else if (scenario === 'auth') {
    console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'authentication failed' } }));
  } else console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: args.join(' ') } }));
}
`);
  assert.equal(await send('default'), 'unchanged');
  assert.equal(await send(model), model);
  await scenario('current');
  assert.equal(await send(model), 'unchanged');
  await scenario('config');
  assert.equal(await send(model), 'route=' + model);
  await scenario('fallback');
  const stream = '--input-format stream-json --output-format stream-json';
  const flags = stream + ' --model ' + model;
  assert.equal(await send(model), flags + ' --dangerously-skip-permissions');
  assert.equal(await send(model, 'on-request'), flags);
  assert.equal(await send(model, 'auto', 'canvas-only'), flags);
  assert.equal(await send(model, 'auto', 'plan'), stream + ' --mode plan --model ' + model);
  await scenario('error');
  await assert.rejects(send(model), /flags provided but not defined: -bad/);
  await scenario('auth');
  await assert.rejects(send(model), /authentication failed/);
});

test('launch fixture keeps HOME available until on-demand inspection finishes without spawning on passive discovery', {
  skip: process.platform === 'win32',
}, async t => {
  const output = await mkdtemp(path.join(tmpdir(), 'opentv-probe-'));
  t.after(() => rm(output, { recursive: true, force: true }));
  const marker = path.join(output, 'probed');
  let home = '';
  await t.test('passive discovery does not spawn agy; explicit inspect waits for HOME cleanup', async child => {
    await fixture(child, 'agy', `
if (args.includes('--help')) require('node:fs').writeFileSync(${JSON.stringify(marker)}, process.env.HOME);
`);
    home = process.env.HOME!;
    await discoverLocalAgents();
    await assert.rejects(stat(marker), { code: 'ENOENT' });
    // Start explicit single-agent inspection without awaiting; child teardown waits via waitForAgentDiscoveryIdle().
    void inspectLocalAgent('agy');
  });
  assert.equal(await readFile(marker, 'utf8'), home);
  await assert.rejects(stat(home), { code: 'ENOENT' });
});
