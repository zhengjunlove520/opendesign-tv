import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { DesktopSidecarManager } from '../src/sidecar.ts';
import { createShutdown } from '../src/updates.ts';

for (const mode of ['quit', 'restart']) {
  for (const outcome of ['clean', 'forced', 'stuck', 'nonzero']) {
    test(`sidecar drain on ${mode} with ${outcome} exit`, async t => {
      t.mock.timers.enable({ apis: ['setTimeout'] });
      const calls = [];
      const logs = [];
      const child = Object.assign(new EventEmitter(), {
        connected: true, exitCode: null, signalCode: null,
        send(message) { calls.push(message); },
        kill(signal) { calls.push(signal); },
      });
      const manager = new DesktopSidecarManager({
        appRoot: '/', projectsDir: '/', diagnostics: { logger: { log: (...args) => logs.push(args) } },
      });
      manager.child = child;
      const updater = Object.assign(new EventEmitter(), {
        autoInstallOnAppQuit: true, quitAndInstall() { calls.push('install'); },
      });
      let result;
      const shutdown = createShutdown(async () => {
        result = await manager.stop();
        calls.push('stopped');
      }, () => calls.push('quit'), () => calls.push('error'));
      const done = mode === 'quit' ? shutdown.quit() : shutdown.restartAndInstall(updater);
      assert.deepEqual(calls, ['opentv:shutdown']);
      const killed = outcome === 'forced' || outcome === 'stuck';
      if (killed) {
        t.mock.timers.tick(3500);
        assert.deepEqual(calls, ['opentv:shutdown', 'SIGKILL']);
      }
      if (outcome === 'stuck') t.mock.timers.tick(1500);
      else child.emit('exit', killed ? null : outcome === 'clean' ? 0 : 1, killed ? 'SIGKILL' : null);
      await done;
      const restart = mode === 'restart';
      assert.deepEqual(calls, ['opentv:shutdown', ...killed ? ['SIGKILL'] : [],
        ...outcome === 'stuck' ? (restart ? ['error', 'quit'] : ['quit']) : ['stopped', restart ? 'install' : 'quit']]);
      assert.equal(updater.autoInstallOnAppQuit, !restart || outcome !== 'stuck');
      if (outcome !== 'stuck') assert.deepEqual(result, {
        code: killed ? null : outcome === 'clean' ? 0 : 1, signal: killed ? 'SIGKILL' : null, forced: killed,
      });
      if (killed) assert.ok(logs.some(([, level, , fields]) => level === 'warn' && fields.reason === 'shutdown_deadline'));
    });
  }
}
