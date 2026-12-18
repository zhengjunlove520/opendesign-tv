import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ProviderService } from '../server/providers/store.ts';

test('redacted reports never grant raw memory upload and revocation clears the separate local opt-in', async t => {
  const root = await mkdtemp(join(tmpdir(), 'Open TV native '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'config.json');
  const settings = { telemetryEnabled: true, diagnosticsEnabled: true };
  const service = new ProviderService(config);
  const electron = 'data:text/javascript,' + encodeURIComponent(`
    import { EventEmitter } from 'node:events';
    export const app = Object.assign(new EventEmitter(), {
      whenReady: async () => {}, getVersion: () => '1.0.0', isPackaged: true, setPath() {},
    });
    export const calls = [];
    export const crashReporter = {
      start(options) { calls.push(options.uploadToServer); },
      setUploadToServer(enabled) { calls.push(enabled); },
    };
    export const dialog = {}, powerMonitor = {}, shell = {};
    export const session = { defaultSession: { fetch: async () => new Response(null, { status: 200 }) } };
  `);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'electron') return { shortCircuit: true, url: electron };
      return next(specifier, context);
    },
  });
  t.after(() => hooks.deregister());
  const { app, calls } = await import(electron);
  const { startDiagnostics } = await import(new URL('../desktop/src/observability.ts', import.meta.url).href);
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 200 }));
  Object.assign(globalThis, { __OPENTV_NATIVE_REPORTS__: true, __OPENTV_SENTRY_DSN__: 'https://public@example.invalid/1' });
  t.after(() => {
    Reflect.deleteProperty(globalThis, '__OPENTV_NATIVE_REPORTS__');
    Reflect.deleteProperty(globalThis, '__OPENTV_SENTRY_DSN__');
  });
  for (const value of [undefined, 'true', true]) {
    await writeFile(config, JSON.stringify({ settings, nativeCrashReportsEnabled: value }));
    const diagnostics = startDiagnostics({
      logs: root, crashDumps: root, config, dist: root, channel: 'stable',
      tracker: { isActive: () => true, isDiagnosticsActive: () => true },
      locale: () => 'en-US', window: () => null, stopping: () => false,
    });
    try {
      assert.equal(calls.at(-1), value === true);
      if (value === true) {
        await service.updateUserSettings({ diagnosticsEnabled: false });
        diagnostics.sidecar.message('opentv:consent-changed');
        assert.equal(calls.at(-1), false);
        await service.updateUserSettings(settings);
        assert.equal(JSON.parse(await readFile(config, 'utf8')).nativeCrashReportsEnabled, undefined);
      }
    } finally {
      app.emit('will-quit');
      app.removeAllListeners();
    }
  }
});
