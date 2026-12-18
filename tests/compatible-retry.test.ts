import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listCompatibleModels, resetCompatibleFailures, testCompatibleConnection } from '../server/providers/compatible.ts';

const baseUrl = 'https://api.example.invalid/v1';

test('catalog failures back off on demand, stop, and reset after manual refresh or a config edit', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  let calls = 0;
  const opts = { providerId: 'offline', baseUrl };
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw Error('unreachable'); });
  await listCompatibleModels(opts);
  for (const [index, delay] of [5000, 10000, 20000, 40000, 80000].entries()) {
    t.mock.timers.tick(delay - 1);
    for (let i = 0; i < 20; i++) await listCompatibleModels(opts);
    assert.equal(calls, index + 1);
    t.mock.timers.tick(1);
    await listCompatibleModels({ ...opts, retry: 'background', forceRefresh: true });
    assert.equal(calls, index + 1);
    await listCompatibleModels(opts);
    assert.equal(calls, index + 2);
  }
  t.mock.timers.tick(86_400_000);
  await listCompatibleModels(opts);
  await listCompatibleModels({ ...opts, retry: 'automatic', forceRefresh: true });
  assert.equal(calls, 6);
  await listCompatibleModels({ ...opts, forceRefresh: true, retry: 'manual' });
  assert.equal(calls, 7);
  t.mock.timers.tick(5000);
  await listCompatibleModels(opts);
  assert.equal(calls, 8);
  await listCompatibleModels({ ...opts, baseUrl: 'https://other.invalid' });
  assert.equal(calls, 9);
});

test('concurrent catalog, forced refresh and connection probe share the wire request and report failure to each caller', async t => {
  let calls = 0;
  let warnings = 0;
  const opts = { providerId: 'shared', baseUrl, onCatalogFailure: () => warnings++ };
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response(null, { status: 502 }); });
  const [, , , result] = await Promise.all([
    listCompatibleModels(opts),
    listCompatibleModels({ ...opts, forceRefresh: true }),
    listCompatibleModels({ ...opts, signal: new AbortController().signal }),
    testCompatibleConnection(opts),
  ]);
  assert.equal(calls, 1);
  assert.equal(warnings, 3);
  assert.equal(result.ok, false);
});

test('reachable catalogs retain their one minute TTL and explicit refresh', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'model-' + ++calls }] }));
  const opts = { providerId: 'healthy', baseUrl };
  assert.equal((await listCompatibleModels(opts))[0].id, 'model-1');
  t.mock.timers.tick(59_999);
  assert.equal((await listCompatibleModels(opts))[0].id, 'model-1');
  t.mock.timers.tick(1);
  assert.equal((await listCompatibleModels(opts))[0].id, 'model-2');
  assert.equal((await listCompatibleModels({ ...opts, forceRefresh: true }))[0].id, 'model-3');
});

test('cancelling one caller leaves the shared catalog available to another', async t => {
  const controller = new AbortController();
  const response = Promise.withResolvers<Response>();
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return response.promise; });
  const opts = { providerId: 'cancel', baseUrl };
  const first = listCompatibleModels({ ...opts, signal: controller.signal });
  const second = listCompatibleModels(opts);
  controller.abort();
  assert.deepEqual(await first, []);
  response.resolve(Response.json({ data: [{ id: 'remaining' }] }));
  assert.equal((await second)[0].id, 'remaining');
  assert.equal(calls, 1);
});

test('a background preflight cannot bypass the failure of a lookup that joined a probe', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw Error('offline'); });
  const opts = { providerId: 'preview-first', baseUrl };
  await Promise.all([testCompatibleConnection(opts), listCompatibleModels(opts)]);
  await listCompatibleModels(opts);
  assert.equal(calls, 1);
  await listCompatibleModels({ ...opts, forceRefresh: true });
  assert.equal(calls, 1);
});

test('saving settings during a retry discards the old failure and a successful probe restores discovery', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  const opts = { providerId: 'reset', baseUrl };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls <= 3) throw Error('offline');
    return Response.json({ data: [{ id: 'recovered' }] });
  });
  await listCompatibleModels(opts);
  t.mock.timers.tick(5000);
  const pending = listCompatibleModels(opts);
  resetCompatibleFailures(opts.providerId);
  await pending;
  await listCompatibleModels(opts);
  assert.equal(calls, 3);
  assert.equal((await testCompatibleConnection(opts)).ok, true);
  assert.equal((await listCompatibleModels(opts))[0]?.id, 'recovered');
});

test('a save supersedes an initial in-flight lookup even if the endpoint is unchanged', async t => {
  const opts = { providerId: 'initial', baseUrl };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw Error('offline');
    return Response.json({ data: [{ id: 'saved' }] });
  });
  const first = listCompatibleModels(opts);
  resetCompatibleFailures(opts.providerId);
  const second = listCompatibleModels(opts);
  await first;
  assert.equal((await second)[0]?.id, 'saved');
  assert.equal(calls, 2);
});

test('a successful probe cannot revive a catalog invalidated by a failed refresh', async t => {
  const opts = { providerId: 'probe-recovery', baseUrl };
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 2) throw Error('offline');
    return Response.json({ data: [{ id: calls === 1 ? 'removed' : 'new' }] });
  });
  assert.equal((await listCompatibleModels(opts))[0].id, 'removed');
  await listCompatibleModels({ ...opts, forceRefresh: true });
  assert.equal((await testCompatibleConnection(opts)).ok, true);
  assert.equal((await listCompatibleModels(opts))[0].id, 'new');
});

test('cancelling the last waiter aborts the network request without starting backoff', async t => {
  const opts = { providerId: 'cancel-last', baseUrl };
  const controller = new AbortController();
  let network: AbortSignal | undefined;
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    if (network) return Response.json({ data: [{ id: 'fresh' }] });
    network = init.signal!;
    return new Promise<Response>((_, reject) => network!.addEventListener('abort', () => reject(network!.reason)));
  });
  const first = listCompatibleModels({ ...opts, signal: controller.signal });
  controller.abort();
  assert.deepEqual(await first, []);
  assert.equal(network?.aborted, true);
  assert.equal((await listCompatibleModels(opts))[0]?.id, 'fresh');
});

for (const retry of ['automatic', 'background'] as const) {
  test(`a suppressed ${retry} lookup cannot turn an in-flight preview into the final retry`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1 });
    const opts = { providerId: 'preview-' + retry, baseUrl };
    const response = Promise.withResolvers<Response>();
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      if (++calls === 6) return response.promise;
      if (calls < 6) throw Error('offline');
      return Response.json({ data: [{ id: 'available' }] });
    });
    for (const delay of [0, 5000, 10000, 20000, 40000]) {
      t.mock.timers.tick(delay);
      await listCompatibleModels(opts);
    }
    if (retry === 'background') t.mock.timers.tick(80000);
    const probe = testCompatibleConnection(opts);
    const lookup = listCompatibleModels({ ...opts, retry });
    response.resolve(new Response(null, { status: 502 }));
    assert.equal((await probe).ok, false);
    assert.deepEqual(await lookup, []);
    assert.equal(calls, 6);
    if (retry === 'automatic') t.mock.timers.tick(80000);
    assert.equal((await listCompatibleModels(opts))[0]?.id, 'available');
    assert.equal(calls, 7);
  });
}
