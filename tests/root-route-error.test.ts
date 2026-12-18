import assert from 'node:assert/strict';
import { it } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';
import { createTestViteModuleLoader } from './helpers/vite-loader.ts';

it('records a root route failure once and sends only the sanitized fault to the desktop host', async (t) => {
  const vite = await createTestViteModuleLoader(t);
  const { RootRouteErrorBoundary } = await vite.ssrLoadModule('/src/components/common/RootRouteErrorBoundary.tsx');
  const { getClientDiagnosticsSnapshot } = await vite.ssrLoadModule('/src/diagnostics/clientDiagnostics.ts');
  const { bindHost, createStandaloneHost } = await vite.ssrLoadModule('/src/host.ts');
  Object.assign(globalThis, {
    window: { location: { pathname: '/private/project' }, matchMedia: () => ({ matches: false }) },
    document: { documentElement: { setAttribute() {}, style: {} } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  const { initializeStore } = await vite.ssrLoadModule('/src/store/useAppStore.ts');
  const mount = initializeStore({ get: () => null, set() {} });
  t.after(() => mount.dispose());
  const reports: unknown[] = [];
  const unbind = bindHost(createStandaloneHost({ __OPENTV_DESKTOP__: {
    exportDiagnostics: async () => {},
    openLogsDir: async () => {},
    rendererError: async (reason: unknown, fault: unknown) => { reports.push({ reason, fault }); },
  } }));
  t.after(unbind);
  const error = new Error('Loading chunk failed /private/project test@example.org token=secret');
  error.name = 'test@example.org';
  error.stack = 'Error\n    at render (/private/project/view.js:12:3)';
  const { renderRouteError } = await vite.ssrLoadModule('/@fs/' + fileURLToPath(new URL('./fixtures/route-error.ts', import.meta.url)));
  // SSR skips effects. Replay the committed effect twice as React StrictMode does.
  const effects: React.EffectCallback[] = [];
  t.mock.method(React, 'useEffect', (effect: React.EffectCallback, deps?: unknown[]) => {
    if (deps?.includes(error)) effects.push(effect);
  });
  assert.match(renderRouteError(RootRouteErrorBoundary, error), /root-route-error-boundary/);
  assert.equal(effects.length, 1);
  const [effect] = effects;
  effect();
  effect();
  const { errors } = getClientDiagnosticsSnapshot();
  assert.deepEqual(errors, [{
    ts: errors[0]?.ts, kind: 'route_boundary', routeTemplate: '/', errorName: 'Error', chunkFailed: true,
  }]);
  assert.deepEqual(reports, [{
    reason: 'route_boundary', fault: { name: 'Error', locations: [{ file: 'view.js', line: 12, column: 3 }] },
  }]);
});
