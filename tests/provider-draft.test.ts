import { callOpenTvMcpTool } from '../server/mcp/tools.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { createServer } from './fixtures/server.ts';
import { listFalModels } from '../server/providers/fal.ts';

async function fixture(context: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'opentv-provider-draft-'));
  const configPath = join(root, 'config.json');
  const config = JSON.stringify({ providers: [
    { id: 'fal', kind: 'fal', name: 'fal.ai', enabled: true, baseUrl: 'https://queue.fal.run' },
    { id: 'relay', kind: 'openai-compatible', enabled: true, apiKey: 'saved', baseUrl: 'https://saved.invalid' },
  ] });
  await writeFile(configPath, config);
  const server = await createServer({
    configPath, projectsDir: join(root, 'projects'), templatesPath: join(root, 'templates.json'),
    enableWatcher: false, tracking: { spmA: null }, prismCatalog: { env: 'off' },
  });
  context.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  const save = (body: object) => server.app.request('/api/providers', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  });
  const probe = async (id: string, draft?: object) => {
    const response = await server.app.request(`/api/providers/${id}/test`, {
      method: 'POST', body: JSON.stringify(draft), headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(response.status, 200);
    assert.equal(await readFile(configPath, 'utf8'), config);
    const result = await response.text();
    assert.doesNotMatch(result, /:secret|Bearer saved/);
    return JSON.parse(result);
  };
  return {
    probe, save, config,
    read: () => readFile(configPath, 'utf8'),
    models: (id: string) => server.app.request(`/api/models?providerId=${id}&refresh=true`),
    providers: server.providers,
    projectStore: server.store, executor: server.executor,
  };
}

test('OPEND-7289 tests and syncs the current fal key without saving or sharing the draft catalog', async context => {
  const { probe } = await fixture(context);
  const calls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const auth = new Headers(init.headers).get('authorization');
    calls.push(`${new URL(url).pathname} ${auth}`);
    if (auth === 'Key bad:secret') return new Response(null, { status: 401 });
    if (auth === 'Key offline:secret') throw new Error('offline');
    return Response.json({ models: [{ endpoint_id: auth === 'Key persisted' ? 'flux-saved' : 'flux-preview' }] });
  });
  await listFalModels({ apiKey: 'persisted', forceRefresh: true });
  for (const catalogOnly of [false, true]) {
    const result = await probe('fal', { apiKey: '  id:secret ', baseUrl: 'https://rest.alpha.fal.ai', catalogOnly });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.models[0].id, 'fal:flux-preview');
    assert.equal((await listFalModels({ apiKey: 'persisted' }))[0].id, 'fal:flux-saved');
    assert.equal((await probe('fal', { apiKey: 'bad:secret', catalogOnly })).ok, false);
    assert.equal((await probe('fal', { apiKey: 'offline:secret', catalogOnly })).ok, false);
    assert.equal((await probe('fal', { apiKey: '   ', catalogOnly })).ok, false);
  }
  const expected = ['/v1/models Key id:secret', '/v1/models Key bad:secret', '/v1/models Key offline:secret'];
  assert.deepEqual(calls, ['/v1/models Key persisted', ...expected, ...expected]);
  assert.deepEqual(await listFalModels({ apiKey: 'bad:secret' }), []);
});

test('OPEND-7289 keeps saved credentials on their original endpoint and uses draft credentials on a new URL', async context => {
  const { probe } = await fixture(context);
  const calls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(`${url} ${new Headers(init.headers).get('authorization')}`);
    return Response.json({ data: [{ id: 'draft-model' }] });
  });
  const baseUrl = 'https://draft.invalid/v1';
  assert.equal((await probe('relay')).ok, true);
  assert.equal((await probe('relay', { baseUrl })).ok, false);
  const draft = { baseUrl, apiKey: 'new:secret' };
  assert.equal((await probe('relay', { apiKey: draft.apiKey, expectedKind: 'openai-compatible', expectedBaseUrl: baseUrl })).ok, false);
  assert.equal((await probe('relay', { ...draft, expectedKind: 'fal', expectedBaseUrl: 'https://saved.invalid' })).ok, false);
  assert.equal((await probe('relay', draft)).ok, true);
  const synced = await probe('relay', { ...draft, catalogOnly: true });
  assert.equal(synced.models[0].id, 'draft-model');
  assert.deepEqual(calls, ['https://saved.invalid/models Bearer saved', ...Array(2).fill(`${baseUrl}/models Bearer new:secret`)]);
});

test('OPEND-7289 save rejects rebinding a saved key and accepts an explicit replacement', async context => {
  const api = await fixture(context);
  const calls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(`${url} ${new Headers(init.headers).get('authorization')}`);
    return Response.json({ data: [{ id: 'relay-model' }] });
  });
  const rejected = await api.save({ id: 'relay', kind: 'openai-compatible', enabled: true, baseUrl: 'https://attacker.invalid', hasApiKey: true });
  assert.equal(rejected.status, 400);
  assert.match(await rejected.text(), /API key|Base URL/i);
  const stale = await api.save({ id: 'relay', expectedKind: 'openai-compatible', apiKey: 'draft:secret' });
  assert.equal(stale.status, 400);
  assert.doesNotMatch(await stale.text(), /draft:secret/);
  assert.equal((await api.save({ id: 'relay', createOnly: true, kind: 'wavespeed', apiKey: 'new:secret' })).status, 400);
  assert.equal(await api.read(), api.config);
  await api.models('relay');
  assert.deepEqual(calls, ['https://saved.invalid/models Bearer saved']);
  const saved = await api.save({ id: 'relay', kind: 'openai-compatible', enabled: true, baseUrl: 'https://new.invalid', apiKey: 'new:secret' });
  assert.equal(saved.status, 200);
  calls.length = 0;
  const listed = await api.models('relay');
  assert.deepEqual(calls, ['https://new.invalid/models Bearer new:secret']);
  assert.doesNotMatch(await listed.text(), /new:secret|Bearer saved/);
});

test('OPEND-7289 keeps same-address toggles, kind changes and env fallback keys bound to their endpoint', async context => {
  const api = await fixture(context);
  const previousKey = process.env.ATLASCLOUD_API_KEY;
  process.env.ATLASCLOUD_API_KEY = 'env:secret';
  context.after(() => { if (previousKey === undefined) delete process.env.ATLASCLOUD_API_KEY;
    else process.env.ATLASCLOUD_API_KEY = previousKey; });
  const calls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(`${url} ${new Headers(init.headers).get('authorization')}`);
    return Response.json({ data: [] });
  });
  assert.equal((await api.save({ id: 'relay', kind: 'openai-compatible', enabled: false })).status, 200);
  assert.equal(JSON.parse(await api.read()).providers.find((p: { id: string }) => p.id === 'relay').apiKey, 'saved');
  assert.equal((await api.save({ id: 'relay', kind: 'openai-compatible', enabled: true, baseUrl: 'https://saved.invalid' })).status, 200);
  await api.models('relay');
  assert.deepEqual(calls, ['https://saved.invalid/models Bearer saved']);
  for (const enabled of [false, true]) {
    const response = await api.save({ id: 'atlascloud', enabled });
    assert.equal((await response.json()).provider.hasApiKey, true);
    assert.doesNotMatch(await api.read(), /env:secret/);
  }
  const beforeReject = await api.read();
  assert.equal((await api.save({ id: 'relay', kind: 'fal', baseUrl: 'https://saved.invalid' })).status, 400);
  assert.equal((await api.save({ id: 'atlascloud', kind: 'atlascloud', enabled: true, baseUrl: 'https://attacker.invalid' })).status, 400);
  assert.equal(await api.read(), beforeReject);
  assert.equal((await api.save({ id: 'atlascloud', kind: 'atlascloud', enabled: true, baseUrl: 'https://attacker.invalid', apiKey: '' })).status, 200);
  calls.length = 0;
  await api.models('atlascloud');
  assert.ok(calls.length > 0 && calls.every(call => call.startsWith('https://attacker.invalid/') && call.endsWith(' null') && !call.includes('env:secret')));
});

test('OPEND-7289 custom media catalogs keep their own hosts, credentials and provider bindings', async context => {
  const api = await fixture(context);
  const calls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const { host, pathname } = new URL(url);
    calls.push(`${host}${pathname} ${new Headers(init.headers).get('authorization')}`);
    if (host !== 'custom.invalid') return new Response(null, { status: 401 });
    return Response.json({ models: [{ endpoint_id: 'flux-image' }], data: [{ model_id: 'flux-image' }] });
  });
  const draft = { apiKey: 'custom:secret', baseUrl: 'https://custom.invalid' };
  assert.ok((await api.probe('fal', draft)).ok);
  assert.deepEqual(calls, ['custom.invalid/v1/models Key custom:secret']);
  for (const kind of ['fal', 'wavespeed']) {
    const id = `custom-${kind}`;
    const model = `${kind}:flux-image`;
    await api.save({ id: kind, apiKey: 'builtin', enabled: true });
    await api.save({ id, kind, ...draft, enabled: true, createOnly: true });
    const catalog = await api.providers.listModels({ refresh: true });
    assert.deepEqual(catalog.filter(entry => entry.id === model).map(entry => entry.providerId), [id]);
    const binding = await api.providers.resolveNodeModelBinding({ nodeType: 'image', providerId: id, model });
    assert.equal(binding.providerId, id);
    assert.equal((await api.providers.resolveModel(model, 'image', id)).provider.id, id);
  }
  assert.ok(calls.includes('custom.invalid/api/v3/models Bearer custom:secret'));
});

test('OPEND-7289 a rejected compatible sync reports failure even with saved custom rows', async context => {
  const api = await fixture(context);
  context.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  await api.save({ id: 'relay', customModels: [{ id: 'stored-model', modality: 'text' }] });
  const result = await (await api.models('relay')).json();
  assert.equal(result.models[0].id, 'stored-model');
  assert.equal(result.warnings?.[0].providerId, 'relay');
});

for (const overlap of [false, true]) {
  test(`a hidden catalog lookup cannot block foreground recovery (overlap=${overlap})`, async t => {
    const api = await fixture(t);
    await api.save({ id: 'relay', enabled: true });
    t.mock.timers.enable({ apis: ['Date'], now: 1 });
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      if (++calls === 1) throw Error('offline');
      return Response.json({ data: [{ id: 'available' }] });
    });
    const opts = { providerId: 'relay' };
    await api.providers.listModels(opts);
    t.mock.timers.tick(31_000);
    const background = api.providers.listModels({ ...opts, retry: 'background' });
    if (!overlap) {
      await background;
      assert.equal(calls, 1);
    }
    const models = await api.providers.listModels(opts);
    await background;
    assert.equal(models[0]?.id, 'available');
    assert.equal(calls, 2);
  });
}

test('an explicit MCP catalog refresh can recover a failed provider immediately', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw Error('offline');
    return Response.json({ data: [{ id: 'available' }] });
  });
  const opts = { providerId: 'relay' };
  await api.providers.listModels(opts);
  await callOpenTvMcpTool('opentv_list_models', { ...opts, refresh: true }, api);
  assert.equal(calls, 2);
});

test('partial catalogs replace stale fast results and retain the aggregate throttle for other providers', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  await api.save({ id: 'fal', enabled: true, apiKey: 'mock', baseUrl: 'https://fal.invalid' });
  let offline = false;
  let fal = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('fal.invalid')) fal++;
    if (url.includes('saved.invalid') && !offline) return Response.json({ data: [{ id: 'old-model' }] });
    return new Response(null, { status: 502 });
  });
  const hasRelay = (models: Array<{ providerId: string }>) => models.some(model => model.providerId === 'relay');
  assert.equal(hasRelay(await api.providers.listModels()), true);
  offline = true;
  assert.equal(hasRelay(await api.providers.listModels({ refresh: true })), false);
  assert.equal(hasRelay(await api.providers.listModelsFast()), false);
  const query = { query: 'uncached' };
  await api.providers.listModels(query);
  assert.ok(fal > 0);
  const before = fal;
  for (let i = 0; i < 5; i++) await api.providers.listModels(query);
  assert.equal(fal, before);
});

for (const retry of ['automatic', 'background'] as const) {
  test(`a delayed ${retry} catalog cannot overwrite manual recovery`, async t => {
    const api = await fixture(t);
    await api.save({ id: 'relay', enabled: true });
    await api.save({ id: 'fal', enabled: true, apiKey: 'mock', baseUrl: 'https://slow.invalid' });
    const started = Promise.withResolvers<void>();
    const delayed = Promise.withResolvers<Response>();
    let relay = 0;
    let fal = 0;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.includes('saved.invalid')) {
        if (++relay === 1) throw Error('offline');
        return Response.json({ data: [{ id: 'recovered' }] });
      }
      if (url.includes('slow.invalid') && ++fal === 1) {
        started.resolve();
        return delayed.promise;
      }
      return new Response(null, { status: 502 });
    });
    await api.providers.listModels({ providerId: 'relay' });
    const earlier = api.providers.listModels({ retry });
    await started.promise;
    const active = await api.providers.listModels({ refresh: true, retry: 'manual' });
    delayed.resolve(new Response(null, { status: 502 }));
    await earlier;
    assert.ok(active.some(m => m.id === 'recovered'));
    assert.ok((await api.providers.listModelsFast()).some(m => m.id === 'recovered'));
  });
}

test('a newer manual refresh can cache a recovered provider while another stays offline', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  await api.save({ id: 'offline', enabled: true, kind: 'openai-compatible', baseUrl: 'https://offline.invalid' });
  await api.save({ id: 'fal', enabled: true, apiKey: 'mock', baseUrl: 'https://slow.invalid' });
  const started = Promise.withResolvers<void>();
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  const automatic = Promise.withResolvers<Response>();
  const manual = Promise.withResolvers<Response>();
  const recovered = Promise.withResolvers<void>();
  let fal = 0;
  let ready = false;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (ready && url.includes('saved.invalid')) {
      recovered.resolve();
      return Response.json({ data: [{ id: 'recovered' }] });
    }
    if (url.includes('slow.invalid')) {
      started.resolve();
      return ++fal === 1 ? automatic.promise : manual.promise;
    }
    return new Response(null, { status: 502 });
  });
  for (const providerId of ['relay', 'offline']) await api.providers.listModels({ providerId });
  const first = api.providers.listModels();
  await started.promise;
  ready = true;
  const refresh = api.providers.listModels({ refresh: true, retry: 'manual' });
  await recovered.promise;
  automatic.resolve(new Response(null, { status: 502 }));
  await first;
  manual.resolve(new Response(null, { status: 502 }));
  assert.ok((await refresh).some(m => m.id === 'recovered'));
  assert.ok((await api.providers.listModelsFast()).some(m => m.id === 'recovered'));
});

test('a provider-specific sync only overrides that provider’s backoff', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  await api.save({ id: 'other', kind: 'openai-compatible', enabled: true, baseUrl: 'https://other.invalid' });
  const hosts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    hosts.push(new URL(url).hostname);
    return new Response(null, { status: 502 });
  });
  await api.providers.listModels({ providerId: 'relay' });
  await api.providers.listModels({ providerId: 'other' });
  hosts.length = 0;
  await api.providers.listModels({ refresh: true, retry: 'manual', retryProvider: 'other' });
  assert.deepEqual(hosts.filter(host => ['saved.invalid', 'other.invalid'].includes(host)), ['other.invalid']);
});

test('a suppressed foreground lookup keeps the original recovery deadline', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw Error('offline');
    return Response.json({ data: [{ id: 'available' }] });
  });
  const opts = { providerId: 'relay' };
  await api.providers.listModels({ ...opts, retry: 'background' });
  t.mock.timers.tick(1000);
  await api.providers.listModels(opts);
  assert.equal(calls, 1);
  t.mock.timers.tick(4000);
  assert.equal((await api.providers.listModels(opts))[0]?.id, 'available');
});

test('same-query catalog caching respects retry deadlines for network and HTTP failures', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw Error('offline');
    if (calls === 2) return new Response(null, { status: 502 });
    return Response.json({ data: [{ id: 'available' }] });
  });
  const lookup = () => api.providers.listModels({ providerId: 'relay' });
  await lookup();
  for (const [index, delay] of [5000, 10_000].entries()) {
    t.mock.timers.tick(delay - 1);
    await lookup();
    assert.equal(calls, index + 1);
    t.mock.timers.tick(1);
    await lookup();
    assert.equal(calls, index + 2);
  }
  assert.equal((await lookup())[0]?.id, 'available');
  assert.equal(calls, 3);
});

test('a cancelled waiter cannot cache an empty catalog ahead of the shared fetch', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  const started = Promise.withResolvers<void>();
  const result = Promise.withResolvers<Response>();
  t.mock.method(globalThis, 'fetch', async () => {
    started.resolve();
    return (await result.promise).clone();
  });
  const opts = { providerId: 'relay' };
  const controller = new AbortController();
  const request = api.providers.listModels({ ...opts, signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(request, { name: 'AbortError' });
  result.resolve(Response.json({ data: [{ id: 'available' }] }));
  assert.equal((await api.providers.listModels(opts))[0]?.id, 'available');
});

test('a successful connection test releases partial aggregate catalogs before their deadline', async t => {
  const api = await fixture(t);
  await api.save({ id: 'relay', enabled: true });
  t.mock.timers.enable({ apis: ['Date'], now: 1 });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) throw Error('offline');
    return Response.json({ data: [{ id: 'recovered' }] });
  });
  const lookup = () => api.providers.listModels({ providerId: 'relay' });
  assert.deepEqual(await lookup(), []);
  assert.equal((await api.providers.testProvider('relay')).ok, true);
  assert.equal((await lookup())[0]?.id, 'recovered');
});

test('AtlasCloud failure still blocks unqualified media routing across providers', async t => {
  const { providers } = await fixture(t);
  const request = { model: 'shared-image' };
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('atlas.invalid')) throw Error('offline');
    return Response.json({ data: [{ id: request.model }] });
  });
  const select = await providers.mediaCatalog([request], [
    { id: 'atlascloud', name: 'Atlas', kind: 'atlascloud', enabled: true, baseUrl: 'https://atlas.invalid', apiKey: 'mock' },
    { id: 'media', name: 'Media', kind: 'openai-compatible', enabled: true, baseUrl: 'https://media.invalid', apiKey: 'mock' },
  ]);
  assert.equal(select('image', { ...request, providerId: 'media' }).entry?.providerId, 'media');
  assert.equal(select('image', request).entry, undefined);
});
