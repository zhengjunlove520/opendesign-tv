import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { closePackagedApp, quitDiagnostics } from './close.mjs';
import { COMPILE_TIMEOUT, run, windowBinary, windowSource, windowTool } from './window.mjs';

// The macOS diagnostics read the process table with POSIX ps.
const noPs = { skip: process.platform === 'win32' && 'POSIX ps unavailable' };

function fakeApp() {
  const app = new EventEmitter();
  Object.assign(app, { pid: 4242, exitCode: null, signalCode: null, signals: [] });
  app.kill = signal => {
    app.signals.push(signal);
    setImmediate(() => {
      app.signalCode = signal;
      app.emit('exit', null, signal);
    });
    return true;
  };
  return app;
}

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'otv-window-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

// Stands in for swiftc and the compiled helper without needing Xcode.
function fakeExec(calls, helper = async () => {}, compile = async () => {}) {
  return async (file, args, timeout) => {
    calls.push([file, args, timeout]);
    if (file !== 'xcrun') return helper(args, timeout);
    await compile();
    writeFileSync(args.at(-1), '');
  };
}

test('the window helper compiles once with its own deadline and is reused by later processes', async t => {
  const root = scratch(t);
  const calls = [];
  const exec = fakeExec(calls, undefined, () => sleep(20));
  const [first, second] = await Promise.all([windowTool({ root, exec }), windowTool({ root, exec })]);
  assert.equal(first, second);
  assert.equal(first, windowBinary(root));
  assert.ok(existsSync(first));
  assert.equal(calls.length, 1);
  const [file, [, , source, , output], timeout] = calls[0];
  assert.deepEqual([file, source, timeout], ['xcrun', windowSource, COMPILE_TIMEOUT]);
  assert.equal(dirname(dirname(output)), dirname(first));
  assert.ok(!existsSync(dirname(output)), 'staging directory removed');
  assert.ok(COMPILE_TIMEOUT >= 120_000);
  // A Playwright child process finds the compiled binary without recompiling.
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    'const { windowTool } = await import(process.argv[1]); console.log(await windowTool({ root: process.argv[2], '
    + 'exec: async () => { throw new Error("recompiled"); } }));',
    new URL('./window.mjs', import.meta.url).href, root], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  child.stdout.on('data', chunk => { out += chunk; });
  assert.equal(await new Promise(resolve => child.once('exit', resolve)), 0);
  assert.equal(out.trim(), first);
});

test('a failed compile leaves no temporary directory and can be retried', async t => {
  const root = scratch(t);
  await assert.rejects(windowTool({ root, exec: async () => { throw new Error('swiftc failed'); } }), /swiftc failed/);
  assert.ok(!existsSync(dirname(windowBinary(root))));
  const calls = [];
  assert.equal(await windowTool({ root, exec: fakeExec(calls) }), windowBinary(root));
  assert.equal(calls.length, 1);
});

test('a slow compile does not count against the quit deadline', async t => {
  const root = scratch(t);
  const app = fakeApp();
  const calls = [];
  const exec = fakeExec(calls, args => {
    assert.deepEqual(args, ['4242', '/Apps/OpenTV', 'Close']);
    setImmediate(() => {
      app.exitCode = 0;
      app.emit('exit', 0, null);
    });
  }, () => sleep(150));
  const messages = [];
  await closePackagedApp(app, undefined, 50, '/Apps/OpenTV', { platform: 'darwin', root, exec, log: m => messages.push(m) });
  assert.deepEqual(app.signals, []);
  assert.match(messages[0], /^closePackagedApp 4242: window helper ready in \d+ ms$/);
  assert.match(messages[1], /quit request delivered in \d+ ms$/);
  assert.match(messages[2], /exited \d+ ms after Close$/);
  assert.deepEqual(calls.map(([file, , timeout]) => [file === 'xcrun' ? file : 'helper', timeout]),
    [['xcrun', COMPILE_TIMEOUT], ['helper', 50]]);
  assert.equal(calls[1][0], windowBinary(root));
});

test('a compile or Close failure kills the app before surfacing the error', async t => {
  for (const failing of ['xcrun', 'helper']) {
    const root = scratch(t);
    const app = fakeApp();
    const fail = async () => { throw new Error(failing + ' failed'); };
    const exec = failing === 'xcrun' ? fail : fakeExec([], fail);
    const messages = [];
    await assert.rejects(closePackagedApp(app, undefined, 1000, '/Apps/OpenTV',
      { platform: 'darwin', root, exec, log: m => messages.push(m) }), new RegExp(failing + ' failed'));
    assert.deepEqual(app.signals, ['SIGKILL']);
    if (failing === 'helper') assert.match(messages.at(-1), /quit request failed after \d+ ms: helper failed\n/);
    assert.equal(app.listenerCount('exit'), 0);
  }
});

test('an app that ignores Close is killed after the deadline with its state and logs reported', noPs, async t => {
  const root = scratch(t);
  const logs = join(root, 'Logs');
  mkdirSync(join(logs, 'OpenTV Test'), { recursive: true });
  writeFileSync(join(logs, 'OpenTV Test', 'main.log'), 'older\nbefore-quit waiting for sidecar\n');
  const app = fakeApp();
  const messages = [];
  await closePackagedApp(app, undefined, 50, '/Apps/OpenTV',
    { platform: 'darwin', root, exec: fakeExec([]), logs, log: m => messages.push(m) });
  assert.deepEqual(app.signals, ['SIGKILL']);
  const report = messages.find(m => m.includes('still running 50 ms after Close'));
  assert.match(report, /PID PPID STAT/);
  assert.match(report, /main\.log\nolder\nbefore-quit waiting for sidecar/);
  assert.ok(!messages.some(m => m.includes('exited')));
});

test('quit diagnostics list the app and its child processes', noPs, () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
  try {
    const report = quitDiagnostics(process.pid);
    assert.match(report, new RegExp('^' + child.pid + ' ' + process.pid + ' ', 'm'));
  } finally {
    child.kill();
  }
});

test('a timed-out helper is killed instead of left running', async () => {
  const script = 'console.log(process.pid); setInterval(() => {}, 1000)';
  const error = await run(process.execPath, ['-e', script], 300).then(() => undefined, e => e);
  assert.ok(error?.killed);
  const pid = Number(error.stdout.trim());
  assert.ok(pid > 0);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('the compiled helper rejects a process it does not own', { skip: process.platform !== 'darwin' }, async t => {
  const binary = await windowTool({ root: scratch(t) });
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)']);
  try {
    const error = await run(binary, [String(other.pid), '/Applications/Missing.app/Contents/MacOS/Missing', 'Close'], 30_000)
      .then(() => undefined, e => e);
    assert.equal(error?.code, 1);
    assert.equal(other.exitCode, null);
  } finally {
    other.kill();
  }
});
