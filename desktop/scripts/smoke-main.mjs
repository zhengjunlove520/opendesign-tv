import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Evaluate the real bootstrap and its awaited main chunk in plain ESM. Keep
// Electron pre-ready so the window and update callbacks never run.
const electron = `
  export const crashReporter = { start() {} };
  export const calls = [];
  export const app = new Proxy({
    isPackaged: true,
    getPath: () => process.resourcesPath,
    getVersion: () => '0.0.0',
    setPath() {}, setName() {}, setAppUserModelId() {},
    commandLine: { appendSwitch() {} },
    requestSingleInstanceLock: () => true,
    on() {},
    whenReady: () => new Promise(() => {}),
  }, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== 'function') {
        calls.push([key]);
        return value;
      }
      return (...args) => {
        calls.push([key, ...args]);
        return value(...args);
      };
    },
  });
  export let autoUpdater, BrowserWindow, desktopCapturer, Notification, dialog, ipcMain, Menu,
    nativeImage, nativeTheme, powerMonitor, powerSaveBlocker, safeStorage, screen, session, shell, systemPreferences;
`;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== 'electron') return nextResolve(specifier, context);
    return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(electron) };
  },
});

const home = await mkdtemp(join(tmpdir(), 'opentv-main-'));
try {
  // A disposable, empty resources directory also prevents the early sidecar
  // launch from finding a server executable or opening a port.
  process.resourcesPath = home;
  Object.assign(process.env, {
    OPENTV_EXTRA_CA_CERTS: join(home, 'private roots.pem'),
    HOME: home, USERPROFILE: home, OPENTV_HOME: home,
    OPENTV_CONFIG_PATH: join(home, 'config.json'), OPENTV_TELEMETRY: '0',
  });
  const { calls } = await import('electron');
  await import('../dist/main.mjs');
  assert.equal(process.env.OPENTV_EXTRA_CA_CERTS, undefined,
    'Main must remove the sidecar CA setting before renderer processes inherit its environment');
  assert.deepEqual(calls[0], ['getPath', 'appData']);
  assert.ok(calls.some(([method, event]) => method === 'on' && event === 'before-quit'),
    'Main implementation did not register its shutdown handler');
  assert.ok(calls.some(([method]) => method === 'whenReady'), 'Main did not register startup');
} finally {
  await rm(home, { recursive: true, force: true, maxRetries: 5 });
}
