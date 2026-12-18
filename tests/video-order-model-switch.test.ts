import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { VideoPendingError } from '../server/providers/errors.ts';
import type { CanvasNode, WorkflowJob } from '../shared/types.ts';
import { createQuotaFixture } from './fixtures/opendesign-quota.ts';

// OPEND-7565 follow-up: the user switches the film node to another model while
// the previous order is still pending locally.
async function switchedModelFixture(t: TestContext, name: string) {
  const fixture = await createQuotaFixture(t, { videoQuota: 4, extraVideoModels: ['seedance-2-5-flash'] });
  const { studio, state, createVideoNode } = fixture;
  const { project, canvas } = await studio.store.createProject({ name });
  await studio.store.updateCanvas(project.id, canvas.id, {
    nodes: [createVideoNode('film', '镜1', 'film-1', { model: 'opendesign:seedance-2-5-flash' })],
  });
  let original: 'reconciling' | 'rejected' | 'succeeded' = 'reconciling';
  let originalTaskId = '';
  state.onVideoAccepted = (taskId) => { originalTaskId ||= taskId; };
  state.pollHandler = (taskId) => {
    if (taskId !== originalTaskId) return undefined;
    if (original === 'reconciling') return { task_id: taskId, status: 'running', phase: 'needs_reconciliation' };
    if (original === 'rejected') {
      return { task_id: taskId, status: 'failed', error: { code: 'input_policy', message: 'rejected' } };
    }
    return { task_id: taskId, status: 'succeeded', actual_cost_usd: 0.24 };
  };
  await assert.rejects(studio.executor.runNode(project.id, canvas.id, 'film'),
    (err: unknown) => err instanceof VideoPendingError && err.timedOut === 'needs_reconciliation');
  assert.equal(state.videoAttempts.filter((a) => a.status === 200).length, 1);
  const orders = async () => (await studio.store.getProject(project.id)).videoOrders ?? [];
  const oldOrder = (await orders()).find((o) => o.taskId === originalTaskId)!;
  assert.equal(oldOrder.status, 'pending');
  const setFilm = async (data: Partial<CanvasNode['data']>) => {
    const current = await studio.store.getCanvas(project.id, canvas.id);
    return studio.store.updateCanvas(project.id, canvas.id, {
      nodes: current.nodes.map((n) => n.id === 'film' ? { ...n, data: { ...n.data, ...data } } : n),
    });
  };
  const accepted = () => state.videoAttempts.filter((a) => a.status === 200);
  return {
    ...fixture, project, canvas, oldOrder, orders, setFilm, accepted,
    setOriginal: (next: typeof original) => { original = next; },
  };
}

test('OPEND-7565 model switch: a rejected original order ends and the switched model is ordered exactly once', { timeout: 60_000 }, async (t) => {
  const { studio, project, canvas, oldOrder, orders, setFilm, accepted, setOriginal } =
    await switchedModelFixture(t, 'Rejected then Magi 2');
  setOriginal('rejected');
  await setFilm({ model: 'opendesign:magi-2' });

  const result = await studio.executor.runNode(project.id, canvas.id, 'film');
  assert.equal(result.job.status, 'completed');
  assert.deepEqual(accepted().map((a) => a.model), ['seedance-2-5-flash', 'magi-2'], 'exactly one Magi 2 task');
  const saved = await orders();
  assert.equal(saved.find((o) => o.id === oldOrder.id)?.status, 'failed', 'the rejected order is final');
  const fresh = saved.filter((o) => o.id !== oldOrder.id);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].take.modelId, 'opendesign:magi-2');
  assert.equal(result.node.data.takeHistory?.at(-1)?.modelId, 'opendesign:magi-2');
});

test('OPEND-7565 model switch: a pending original order is only checked until the user confirms one new order', { timeout: 90_000 }, async (t) => {
  const { studio, project, canvas, oldOrder, orders, setFilm, accepted, setOriginal } =
    await switchedModelFixture(t, 'Pending then Magi 2');
  await setFilm({ model: 'opendesign:magi-2' });

  // Switching the model and running only checks the original order.
  await assert.rejects(studio.executor.runNode(project.id, canvas.id, 'film'), (err: unknown) =>
    err instanceof VideoPendingError && err.inputsChanged && err.orderId === oldOrder.id &&
    err.taskId === oldOrder.taskId);
  assert.equal(accepted().length, 1, 'switching the model places no order');

  // The HTTP job ends as a local result: no stale video slot or queue progress.
  const base = `/api/projects/${project.id}/canvases/${canvas.id}/nodes/film/run`;
  const submitted = await studio.app.request(base, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(submitted.status, 202);
  const { jobId } = (await submitted.json()) as { jobId: string };
  let snapshot: { job: WorkflowJob; result?: Record<string, unknown> } | undefined;
  await t.waitFor(async () => {
    const res = await studio.app.request(`/api/jobs/${jobId}?projectId=${project.id}`);
    snapshot = (await res.json()) as typeof snapshot;
    assert.ok(snapshot?.job.finishedAt);
  });
  assert.equal(snapshot!.job.status, 'waiting');
  assert.equal(snapshot!.job.queueReason, undefined, 'no video slot is carried over from the queue');
  assert.equal(snapshot!.job.queueAhead, undefined);
  assert.equal(snapshot!.job.progress, 100);
  assert.match(snapshot!.job.message ?? '', /Current model not submitted. Checking original task/);
  assert.equal(snapshot!.job.videoTask?.taskId, oldOrder.taskId);
  assert.equal(snapshot!.result?.code, 'video_pending');
  assert.equal(snapshot!.result?.inputsChanged, true);
  assert.equal(snapshot!.result?.orderId, oldOrder.id);

  // Checking the original order places nothing either.
  const recovered = await studio.app.request(`/api/projects/${project.id}/video-orders/${oldOrder.id}/recover`, { method: 'POST' });
  assert.deepEqual(await recovered.json(), { status: 'pending', waitTimedOut: 'needs_reconciliation' });
  assert.equal(accepted().length, 1);

  // The user confirms one new order for Magi 2.
  const confirmed = await studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id });
  assert.equal(confirmed.job.status, 'completed');
  assert.deepEqual(accepted().map((a) => a.model), ['seedance-2-5-flash', 'magi-2'], 'one new Magi 2 task');
  let saved = await orders();
  assert.equal(saved.find((o) => o.id === oldOrder.id)?.supersededBy, confirmed.job.id);
  const fresh = saved.filter((o) => o.id !== oldOrder.id);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].take.modelId, 'opendesign:magi-2');
  const newOutput = confirmed.node.data.outputAssets?.[0]?.relativePath;
  assert.ok(newOutput);

  // Replaying the confirmation or running again never orders twice for it.
  await assert.rejects(studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id }),
    /Video order changed/);
  assert.equal(accepted().length, 2);

  // The original order reconciles later: its video is kept as another version.
  setOriginal('succeeded');
  const late = await studio.app.request(`/api/projects/${project.id}/video-orders/${oldOrder.id}/recover`, { method: 'POST' });
  assert.equal(((await late.json()) as { status: string }).status, 'saved');
  const film = (await studio.store.getCanvas(project.id, canvas.id)).nodes.find((n) => n.id === 'film')!;
  assert.equal(film.data.outputAssets?.[0]?.relativePath, newOutput, 'the new result stays active');
  assert.equal(film.data.takeHistory?.length, 2, 'both results are kept');
  assert.equal(film.data.takeHistory?.[film.data.activeTakeIndex ?? -1]?.modelId, 'opendesign:magi-2');
  assert.equal(film.data.takeHistory?.find((take) => take.modelId === 'opendesign:seedance-2-5-flash')?.outputAssets?.length, 1);
  saved = await orders();
  assert.equal(saved.find((o) => o.id === oldOrder.id)?.status, 'saved');
  assert.equal(accepted().length, 2, 'recovery never re-submits');
});

test('OPEND-7565 model switch: an unchanged rerun, including an edited prompt, only checks the original order', { timeout: 60_000 }, async (t) => {
  const { studio, project, canvas, oldOrder, setFilm, accepted } = await switchedModelFixture(t, 'Unchanged rerun');
  await assert.rejects(studio.executor.runNode(project.id, canvas.id, 'film'), (err: unknown) =>
    err instanceof VideoPendingError && !err.inputsChanged && err.taskId === oldOrder.taskId);
  await setFilm({ prompt: 'film-1 with an edited prompt' });
  await assert.rejects(studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id }),
    (err: unknown) => err instanceof VideoPendingError && !err.inputsChanged);
  assert.equal(accepted().length, 1, 'no new order without a changed request');
});

test('OPEND-7565 model switch: a workflow run checks the original order and orders a switched shot only once', { timeout: 90_000 }, async (t) => {
  const { studio, project, canvas, orders, setFilm, accepted, setOriginal } =
    await switchedModelFixture(t, 'Workflow switch');
  const switched = await setFilm({ model: 'opendesign:magi-2', durationSec: 10 });
  await assert.rejects(studio.executor.runWorkflow(project.id, canvas.id, {
    all: true, stopOnError: false, expectedRevision: switched.revision,
  }), (err: unknown) => err instanceof VideoPendingError && err.inputsChanged);
  assert.equal(accepted().length, 1, 'a pending original order blocks automatic reordering');

  setOriginal('rejected');
  const latest = await studio.store.getCanvas(project.id, canvas.id);
  await studio.executor.runWorkflow(project.id, canvas.id, { all: true, stopOnError: false, expectedRevision: latest.revision });
  assert.deepEqual(accepted().map((a) => a.model), ['seedance-2-5-flash', 'magi-2']);
  assert.equal((await orders()).filter((o) => o.take.modelId === 'opendesign:magi-2').length, 1);
});

// Providers other than the OpenDesign account (BYOK) never report a receipt.
function withoutReceipts(studio: { executor: unknown }) {
  const providers = (studio.executor as { providers: { generateVideo: (input: Record<string, unknown>) => Promise<unknown> } }).providers;
  const generate = providers.generateVideo.bind(providers);
  providers.generateVideo = (input) => generate({ ...input, onReceipt: undefined });
}

test('OPEND-7565 model switch: a confirmed new order without a receipt still supersedes the original order', { timeout: 90_000 }, async (t) => {
  const { studio, project, canvas, oldOrder, orders, setFilm, accepted, setOriginal } =
    await switchedModelFixture(t, 'Confirmed BYOK order');
  await setFilm({ model: 'opendesign:magi-2' });
  withoutReceipts(studio);

  const confirmed = await studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id });
  assert.equal(confirmed.job.status, 'completed');
  assert.equal(accepted().length, 2);
  assert.equal((await orders()).find((o) => o.id === oldOrder.id)?.supersededBy, confirmed.job.id);
  const newOutput = confirmed.node.data.outputAssets?.[0]?.relativePath;

  await assert.rejects(studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id }),
    /Video order changed/);
  assert.equal(accepted().length, 2, 'a replayed confirmation orders nothing');

  setOriginal('succeeded');
  const late = await studio.app.request(`/api/projects/${project.id}/video-orders/${oldOrder.id}/recover`, { method: 'POST' });
  assert.equal(((await late.json()) as { status: string }).status, 'saved');
  const film = (await studio.store.getCanvas(project.id, canvas.id)).nodes.find((n) => n.id === 'film')!;
  assert.equal(film.data.outputAssets?.[0]?.relativePath, newOutput, 'the new result stays active');
  assert.equal(film.data.takeHistory?.length, 2);
});

test('OPEND-7565 model switch: a node keeps running normally after a confirmed order without a receipt', { timeout: 120_000 }, async (t) => {
  const { studio, project, canvas, oldOrder, setFilm, accepted, setOriginal } =
    await switchedModelFixture(t, 'Runs after BYOK confirm');
  await setFilm({ model: 'opendesign:magi-2' });
  withoutReceipts(studio);
  await studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id });
  assert.equal(accepted().length, 2);

  // An ordinary rerun and a workflow run generate again without a reorder confirmation.
  assert.equal((await studio.executor.runNode(project.id, canvas.id, 'film')).job.status, 'completed');
  assert.equal(accepted().length, 3);
  const current = await studio.store.getCanvas(project.id, canvas.id);
  await studio.executor.runWorkflow(project.id, canvas.id, { all: true, expectedRevision: current.revision });
  assert.equal(accepted().length, 4);

  // The original order is recovered later: runs still work and its confirmation stays spent.
  setOriginal('succeeded');
  const late = await studio.app.request(`/api/projects/${project.id}/video-orders/${oldOrder.id}/recover`, { method: 'POST' });
  assert.equal(((await late.json()) as { status: string }).status, 'saved');
  assert.equal((await studio.executor.runNode(project.id, canvas.id, 'film')).job.status, 'completed');
  assert.equal(accepted().length, 5);
  await assert.rejects(studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id }),
    /Video order changed/);
  assert.equal(accepted().length, 5);
});

test('OPEND-7565 model switch: confirming one new order submits one task even with a batch count', { timeout: 90_000 }, async (t) => {
  const { studio, project, canvas, oldOrder, orders, setFilm, accepted } = await switchedModelFixture(t, 'Batch confirm');
  await setFilm({ model: 'opendesign:magi-2', batchCount: 3 });
  const confirmed = await studio.executor.runNode(project.id, canvas.id, 'film', { confirmedVideoOrderId: oldOrder.id });
  assert.equal(confirmed.job.status, 'completed');
  assert.deepEqual(accepted().map((a) => a.model), ['seedance-2-5-flash', 'magi-2'], 'exactly one new task');
  assert.equal((await orders()).filter((o) => o.id !== oldOrder.id).length, 1);
});

test('OPEND-7565 model switch: a superseded order does not pause an adaptation run after another failure', { timeout: 90_000 }, async (t) => {
  const { studio, state, createVideoNode } = await createQuotaFixture(t, { videoQuota: 4 });
  const { project, canvas } = await studio.store.createProject({ name: 'Superseded adaptation', tags: ['adaptation'] });
  const saved = await studio.store.updateCanvas(project.id, canvas.id, {
    nodes: [createVideoNode('a1', '镜1', 'ad-1'), createVideoNode('a2', '镜2', 'ad-2')],
  });
  await studio.store.addProjectCost(project.id, 0, {
    id: 'job-old', jobId: 'job-old', taskId: 'vwt_old', accountHash: 'acct', workspaceId: 'ws_team', canvasId: canvas.id,
    nodeId: 'a1', status: 'pending', waitTimedOut: 'needs_reconciliation', supersededBy: 'job-new',
    take: { id: 'take-old', createdAt: new Date().toISOString(), prompt: 'ad-1', modelId: 'opendesign:seedance-2-5-flash' },
  });
  state.faultHandler = ({ prompt }) => prompt === 'ad-1'
    ? { status: 400, body: { error: { code: 'invalid_request', message: 'bad request' } } } : undefined;
  let failure: unknown;
  try {
    await studio.executor.runWorkflow(project.id, canvas.id, {
      all: true, concurrency: 1, stopOnError: false, expectedRevision: saved.revision,
    });
  } catch (error) {
    failure = error;
  }
  assert.doesNotMatch(String(failure ?? ''), /视频订单待确认/);
  assert.ok(state.videoAttempts.some((a) => a.prompt === 'ad-2' && a.status === 200), 'the next shot still runs');
  const a1 = (await studio.store.getCanvas(project.id, canvas.id)).nodes.find((n) => n.id === 'a1')!;
  assert.doesNotMatch(a1.data.errorMessage ?? '', /视频订单待确认/);
});
