import { createTestViteModuleLoader } from './vite-loader.ts';
import type { TestContext } from 'node:test';
import type { CanvasDocument } from '../../shared/types.ts';

export function canvasFixture(id = 'a', revision = 'r0') {
  return {
    projectId: 'p', id, revision, name: id, nodes: [], edges: [],
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    viewport: { x: 0, y: 0, zoom: 1 }, consistencyLock: { locked: false, characterIds: [] },
  } satisfies CanvasDocument;
}

export function sessionFixture(id = 's', canvasId = 'a', modelId = 'model') {
  return { id, projectId: 'p', canvasId, agentId: 'codex', modelId, messages: [] };
}

export async function loadUi(t: TestContext) {
  const vite = await createTestViteModuleLoader(t);
  Object.assign(globalThis, {
    document: { documentElement: { setAttribute() {}, style: {} } },
    window: { matchMedia: () => ({ matches: false }), setTimeout, clearTimeout },
  });
  const { useAppStore: store, initializeStore } = await vite.ssrLoadModule('/src/store/useAppStore.ts');
  const mount = initializeStore({ get: () => null, set() {} });
  t.after(async () => {
    await mount.dispose();
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'window');
  });

  const { api, ApiError } = await vite.ssrLoadModule('/src/api/client.ts');
  const { canvasSaves } = await vite.ssrLoadModule('/src/store/canvasSaves.ts');
  return { store, api, ApiError, canvasSaves, vite, mount };
}
