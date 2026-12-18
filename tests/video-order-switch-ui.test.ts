import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteModuleLoader } from './helpers/vite-loader.ts';
import type { CanvasDocument, CanvasNode, ProjectMetadata, VideoOrder } from '../shared/types.ts';
import { videoOrderInputKey } from '../shared/video-order-inputs.ts';

const film = (model: string, extra: Partial<CanvasNode['data']> = {}): CanvasNode => ({
  id: 'film', type: 'video', position: { x: 0, y: 0 },
  data: {
    label: 'Film', nodeType: 'video', status: 'waiting', model, providerId: 'opendesign-account', mode: 'text-to-video',
    prompt: 'neon rain', aspectRatio: '9:16', resolution: '720p', durationSec: 5, lastJobId: 'job-later', ...extra,
  },
});
const canvasOf = (node: CanvasNode): CanvasDocument => ({ id: 'c', projectId: 'p', name: 'Canvas', nodes: [node], edges: [], revision: 'r1' } as unknown as CanvasDocument);
const project = { aspectRatio: '9:16', entities: [] } as unknown as ProjectMetadata;
const order = (extra: Partial<VideoOrder> = {}): VideoOrder => ({
  id: 'job-old', jobId: 'job-old', taskId: 'vwt_old', accountHash: '', canvasId: 'c', nodeId: 'film', status: 'pending',
  waitTimedOut: 'needs_reconciliation', inputKey: videoOrderInputKey(project, canvasOf(film('opendesign:seedance-2-5-flash')), film('opendesign:seedance-2-5-flash')),
  take: { id: 't', createdAt: '', prompt: 'neon rain', modelId: 'opendesign:seedance-2-5-flash' }, ...extra,
});

async function loadUi(t: TestContext) {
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
  const { api } = await vite.ssrLoadModule('/src/api/client.ts');
  return { store, api, vite };
}

test('adaptation shots offer both choices for the order the server checks, after another job ran', async (t) => {
  const { vite } = await loadUi(t);
  const { shotRecoveries, switchedShotOrder, ShotOrderChoice } = await vite.ssrLoadModule('/src/components/remake/ShotOrderChoice.tsx');
  const node = film('opendesign:magi-2');
  const canvas = canvasOf(node);
  const withOrders = (videoOrders: VideoOrder[]) => ({ ...project, videoOrders });
  // lastJobId moved on to a job that failed before a receipt, or to a workflow child.
  const [recovery] = shotRecoveries(withOrders([order()]), 'c', [node]);
  assert.equal(recovery?.id, 'job-old');
  assert.equal(recovery.nodeId, 'film');
  assert.ok(switchedShotOrder(recovery, node, canvas, undefined), 'the shot offers both choices');
  assert.deepEqual(shotRecoveries(withOrders([order({ supersededBy: 'job-new' })]), 'c', [node]), [], 'a superseded order is not offered');
  const html = renderToStaticMarkup(React.createElement(ShotOrderChoice, {
    number: 1, order: order(), busy: false, onCheck() {}, onConfirmNew() {},
  }));
  assert.match(html, /vwt_old/);
  assert.match(html, /data-testid="adapt-check-original-1"/);
  assert.match(html, /data-testid="adapt-confirm-new-1"/);
});

function seed(store: { setState: (s: object) => void; getState: () => Record<string, unknown> }, node: CanvasNode, calls: string[]) {
  const canvas = canvasOf(node);
  store.setState({
    activeProjectId: 'p', activeCanvasId: 'c', canvases: { 'p:c': canvas }, bootstrapped: true,
    projects: [{ ...project, id: 'p', name: 'P', activeCanvasId: 'c', canvases: [{ id: 'c', name: 'Canvas' }], videoOrders: [order()] }],
    pushToast: (message: string) => { calls.push('toast:' + message); },
    requestConfirmation: async (message: string) => { calls.push('confirm:' + message); return true; },
    saveActiveCanvas: async () => {}, refreshProjects: async () => {}, refreshProjectAssets: async () => {},
    modelsLoaded: true, modelsStatus: 'ready', modelWarnings: [],
    accountStatus: { mode: 'opendesign', signedIn: true, connectorInstalled: true, accountScope: 'acct' },
    models: ['magi-2', 'seedance-2-5-flash'].map(id => ({
      ...(store.getState().models as object[])[0],
      id: 'opendesign:' + id, displayName: id, providerId: 'opendesign-account', providerKind: 'opendesign-account',
      modality: 'video', available: true, supportedModes: ['text-to-video'],
    })),
  });
}

test('confirming one new order validates the node before asking, and a plain run asks nothing', async (t) => {
  const { store, api } = await loadUi(t);
  const calls: string[] = [];
  const runs: unknown[][] = [];
  api.runNode = async (...args: unknown[]) => { runs.push(args); throw new Error('stop'); };

  // An invalid new request is reported without the charge confirmation.
  seed(store, film('opendesign:magi-2', { prompt: '' }), calls);
  await store.getState().runNode('film', undefined, 'job-old');
  assert.ok(calls.some(call => call.startsWith('toast:')), calls.join('\n'));
  assert.ok(!calls.some(call => call.startsWith('confirm:')), calls.join('\n'));
  assert.equal(runs.length, 0);

  // A plain run with switched settings only checks the original order on the server.
  calls.length = 0;
  seed(store, film('opendesign:magi-2'), calls);
  await store.getState().runNode('film');
  assert.ok(!calls.some(call => call.startsWith('confirm:')), calls.join('\n'));
  assert.equal(runs.length, 1, calls.join('\n'));
  assert.equal(runs[0][8], undefined, 'no new order is confirmed');

  // A valid confirmed choice asks once and names the original order.
  calls.length = 0;
  seed(store, film('opendesign:magi-2'), calls);
  await store.getState().runNode('film', undefined, 'job-old');
  assert.equal(calls.filter(call => call.startsWith('confirm:')).length, 1, calls.join('\n'));
  assert.equal(runs.length, 2);
  assert.equal(runs[1][8], 'job-old');

  // The original order settled while the dialog was open: nothing is submitted.
  calls.length = 0;
  seed(store, film('opendesign:magi-2'), calls);
  store.setState({
    requestConfirmation: async () => {
      const [current] = store.getState().projects as ProjectMetadata[];
      store.setState({ projects: [{ ...current, videoOrders: [order({ status: 'saved' })] }] });
      return true;
    },
  });
  await store.getState().runNode('film', undefined, 'job-old');
  assert.equal(runs.length, 2, 'no order after the original settled');
  assert.ok(calls.some(call => call.startsWith('toast:')), calls.join('\n'));
});

test('a superseded original order no longer gates ordinary runs on the canvas', async (t) => {
  const { store, api } = await loadUi(t);
  const calls: string[] = [];
  const runs: unknown[][] = [];
  const recovered: string[] = [];
  api.runNode = async (...args: unknown[]) => { runs.push(args); throw new Error('stop'); };
  for (const [model, status] of [['opendesign:magi-2', 'pending'], ['opendesign:seedance-2-5-flash', 'pending'],
    ['opendesign:magi-2', 'saved']] as const) {
    seed(store, film(model), calls);
    const [current] = store.getState().projects as ProjectMetadata[];
    store.setState({
      projects: [{ ...current, videoOrders: [order({ status, supersededBy: 'job-byok' })] }],
      recoverVideoOrder: async (id: string) => { recovered.push(id); },
    });
    await store.getState().runNode('film');
  }
  assert.deepEqual(recovered, [], 'no recover-only shortcut for a superseded order');
  assert.ok(!calls.some(call => call.startsWith('confirm:')), calls.join('\n'));
  assert.equal(runs.length, 3);
  assert.ok(runs.every(args => args[8] === undefined), 'no confirmation for the superseded order');
});
