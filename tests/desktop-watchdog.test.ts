import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Agent, request } from 'node:http';
import { test } from 'node:test';
import { monitorDesktopStalls, parentGone } from '../server/desktop-watchdog.ts';
import { DiagnosticsRecorder } from '../server/diagnostics.ts';

test('only a missing positive parent PID indicates an orphan', () => {
  for (const raw of [undefined, '', '0', '-1', 'not-a-pid', '2.5']) {
    assert.equal(parentGone(raw, assert.fail), false);
  }
  assert.equal(parentGone(String(process.pid)), false);
  for (const code of ['ESRCH', 'EPERM', 'EINVAL']) {
    assert.equal(parentGone('123', (pid, signal) => {
      assert.equal(pid, 123);
      assert.equal(signal, 0);
      throw Object.assign(new Error(), { code });
    }), code === 'ESRCH');
  }
});

test('the watchdog shuts down without IPC, including before startup finishes', async t => {
  const moduleUrl = new URL('../server/desktop-watchdog.ts', import.meta.url).href;
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import { watchDesktopParent } from ${JSON.stringify(moduleUrl)};
    setInterval(() => {}, 1000);
    watchDesktopParent(async () => { console.log('closed'); });
  `], { env: { ...process.env, OPENTV_PARENT_PID: '2147483647' }, timeout: 5_000 });
  t.after(() => { child.kill(); });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0);
  assert.equal(output.trim(), 'closed');
});

test('desktop stalls record only the duration and bounded code, and stop on close', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1 });
  const recorder = new DiagnosticsRecorder();
  const histogram = {
    max: 2e9, enable: () => true, disable: () => true,
    reset() { this.max = 0; },
  };
  const stop = monitorDesktopStalls(recorder, histogram);
  t.mock.timers.tick(30_000);
  assert.equal(histogram.max, 0);
  assert.deepEqual(recorder.list(), []);
  histogram.max = 2_501_000_000;
  t.mock.timers.tick(30_000);
  stop();
  histogram.max = 4e9;
  t.mock.timers.tick(30_000);
  assert.equal(recorder.list()[0].ts, new Date(30_001).toISOString());
  assert.deepEqual(recorder.list(), [{
    ts: recorder.list()[0].ts, scope: 'server_error', code: 'event_loop_stall', durationMs: 2501, errorCategory: 'timeout',
  }]);
});

test('internal desktop jobs never count as a renderer and synchronous failures release activity', async t => {
  const server = new URL('../server/', import.meta.url);
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import { announceDesktopReady } from ${JSON.stringify(new URL('desktop-startup.ts', server).href)};
    import { eventBus } from ${JSON.stringify(new URL('events.ts', server).href)};
    import { HttpJobs } from ${JSON.stringify(new URL('workflows/http-jobs.ts', server).href)};
    announceDesktopReady('http://127.0.0.1:1234', () => process.exit(1));
    const jobs = new HttpJobs({});
    const off = eventBus.subscribe(() => {});
    console.log(eventBus.subscriberCount);
    off();
    console.log(eventBus.subscriberCount);
    await jobs.run({ req: { query: () => '1' } }, { kind: 'stitch' }, async () => {
      eventBus.emit({ type: 'job:progress', payload: { job: { id: 'raw', kind: 'stitch', status: 'running', progress: 30 } } });
      throw new Error('failed');
    }).catch(() => console.log('failed'));
    process.disconnect();
  `], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], timeout: 15_000 });
  t.after(() => { child.kill(); });
  let output = '';
  child.stdout!.on('data', chunk => { output += chunk; });
  const states: string[] = [];
  child.on('message', (message: { status?: string }) => { if (message.status) states.push(message.status); });
  assert.equal((await once(child, 'close'))[0], 0);
  assert.deepEqual(output.trim().split(/\r?\n/), ['1', '0', 'failed']);
  assert.deepEqual(states, ['running', 'error']);
});

test('desktop readiness, refresh and RSS share the pre-listen watchdog and one shutdown', async t => {
  const watchdog = new URL('../server/desktop-watchdog.ts', import.meta.url);
  const startup = new URL('../server/desktop-startup.ts', import.meta.url);
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import { watchDesktopParent } from ${JSON.stringify(watchdog.href)};
    import { announceDesktopReady } from ${JSON.stringify(startup.href)};
    const shutdown = watchDesktopParent(async () => console.log('closed'), () => console.log('refresh'));
    announceDesktopReady('http://127.0.0.1:1234', shutdown);
    console.log(process.listenerCount('message'), process.listenerCount('disconnect'));
  `], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], timeout: 10_000 });
  t.after(() => { child.kill(); });
  let output = '';
  assert.ok(child.stdout);
  child.stdout.on('data', chunk => { output += chunk; });
  const closed = once(child, 'close');
  const [ready] = await once(child, 'message');
  assert.deepEqual(ready, { type: 'opentv:ready', url: 'http://127.0.0.1:1234' });
  child.send('opentv:refresh-projects');
  child.send('opentv:rss');
  const [sample] = await once(child, 'message');
  assert.equal(sample.type, 'opentv:rss');
  assert.ok(sample.rss > 0);
  child.send('opentv:shutdown');
  child.send('opentv:shutdown');
  assert.equal((await closed)[0], 0);
  assert.deepEqual(output.trim().split(/\r?\n/), ['1 1', 'refresh', 'closed']);
});

test('drains an accepted PATCH over keep-alive before the watchdog exits', { timeout: 15_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'opentv-watchdog-'));
  const config = join(dir, 'config.json');
  const server = new URL('../server/index.ts', import.meta.url);
  const watchdog = new URL('../server/desktop-watchdog.ts', import.meta.url);
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import { createServer } from ${JSON.stringify(server.href)};
    import { watchDesktopParent } from ${JSON.stringify(watchdog.href)};
    const handle = await createServer({ port: 0, enableWatcher: false, writeRuntimeState: false });
    const update = handle.providers.updateUserSettings.bind(handle.providers);
    const closing = Promise.withResolvers();
    handle.providers.updateUserSettings = async (...args) => {
      process.send('accepted');
      await closing.promise;
      return update(...args);
    };
    watchDesktopParent(() => {
      const stopped = handle.close();
      setTimeout(closing.resolve, 100);
      return stopped;
    });
    process.send((await handle.listen()).url);
  `], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'], timeout: 12_000,
    env: {
      HOME: dir, USERPROFILE: dir, OPENTV_HOME: dir, OPENTV_CONFIG_PATH: config, OPENTV_PROJECTS_DIR: join(dir, 'projects'),
      OPENTV_TELEMETRY: '0', OPENTV_PRISM_ENV: 'off', CI: '1',
    },
  });
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  const [url] = await once(child, 'message');
  const accepted = once(child, 'message');
  // Keep the client open beyond both watchdogs, even after the full response.
  const agent = new Agent({ keepAlive: true, timeout: 10_000 });
  t.after(() => agent.destroy());
  const patch = request(url + '/api/settings', {
    agent, method: 'PATCH', headers: { 'Content-Type': 'application/json' },
  });
  const response = once(patch, 'response');
  patch.end('{"theme":"light"}');
  assert.equal((await accepted)[0], 'accepted');
  const start = performance.now();
  child.send('opentv:shutdown');
  const [result] = await response;
  assert.equal(result.statusCode, 200);
  let body = '';
  for await (const chunk of result) body += chunk;
  assert.equal(result.complete, true);
  assert.equal(JSON.parse(body).settings.theme, 'light');
  assert.deepEqual(await exited, [0, null]);
  assert.ok(performance.now() - start < 2000);
  assert.equal(JSON.parse(await readFile(config, 'utf8')).settings.theme, 'light');
  assert.deepEqual((await readdir(dir)).filter(name => /\.lock$|\.tmp-/.test(name)), []);
});

test('the fallback watchdog probes the parent every three seconds', async t => {
  const moduleUrl = new URL('../server/desktop-watchdog.ts', import.meta.url).href;
  const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '-e', `
    import { watchDesktopParent } from ${JSON.stringify(moduleUrl)};
    import { mock } from 'node:test';
    mock.timers.enable({ apis: ['setInterval'] });
    const probe = mock.method(process, 'kill', () => true);
    watchDesktopParent(async () => {});
    mock.timers.tick(3000);
    console.log(probe.mock.callCount());
  `], { env: { OPENTV_PARENT_PID: '123' }, timeout: 5000 });
  t.after(() => { child.kill(); });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  assert.equal((await once(child, 'close'))[0], 0);
  assert.equal(output.trim(), '2');
});
