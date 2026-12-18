import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { z } from 'zod';
import { Hono } from 'hono';
import { standaloneApiPrefix } from '../shared/api-prefix.ts';
import { voiceCompanionRoutes } from '../server/voice-companion.ts';
import { lazyRemake } from '../server/remake/lazy.ts';
import { createServer } from './fixtures/server.ts';

async function fixture(t: TestContext, canAccessProject?: (request: Request, id: string) => boolean) {
  const root = await mkdtemp(join(tmpdir(), 'http-contract-'));
  const server = await createServer({
    canAccessProject, projectsDir: join(root, 'local projects'), configPath: join(root, 'config.json'),
    templatesPath: join(root, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
  });
  t.after(async () => {
    await server.close();
    await rm(root, { recursive: true, force: true });
  });
  return server;
}

test('local HTTP methods and paths', async t => {
  const { app, store, providers } = await fixture(t);
  // Snapshot both lazy routers in full, including every method behind the wildcard mounts.
  const voice = new Hono().route(standaloneApiPrefix + '/voice-companion', voiceCompanionRoutes(providers));
  const remake = await lazyRemake({ store, providers }, error => { throw error; })();
  const routes = (router: typeof app) => [...new Set(router.routes
    .filter(({ path }) => path !== '/*')
    .map(({ method, path }) => method + ' ' + path))].sort();
  t.assert.snapshot({ mounted: routes(app), remake: routes(remake.app), voice: routes(voice) });
});

const text = z.string().min(1);
const project = z.object({
  schemaVersion: z.number(), id: text, name: text, kind: text, rootDir: text,
  linkedExternal: z.boolean(), aspectRatio: text, activeCanvasId: text,
  canvases: z.array(z.object({ id: text, name: text, file: text, nodeCount: z.number() })),
  createdAt: text, updatedAt: text, tags: z.array(text), totalCostUsd: z.number(),
});
const canvas = z.object({
  schemaVersion: z.number(), projectId: text, id: text, name: text, revision: text,
  viewport: z.object({ x: z.number(), y: z.number(), zoom: z.number() }),
  nodes: z.array(z.object({ id: text })), edges: z.array(z.object({ id: text })),
});

test('hosted project reads follow the access decision for each request', async t => {
  const { app, store } = await fixture(t, (request, id) => request.headers.get('x-test-project') === id);
  const { project: saved } = await store.createProject({ name: 'Private project' });
  const path = '/api/opentv/projects/' + saved.id;
  const permitted = await app.request(path, { headers: { 'x-test-project': saved.id } });
  assert.equal(permitted.status, 200);
  const data = z.object({ project, activeCanvas: canvas }).parse(await permitted.json());
  assert.equal(data.project.id, saved.id);
  assert.equal(data.activeCanvas.projectId, saved.id);
  assert.equal((await app.request(path)).status, 404);
});

for (const prefix of ['/api', '/api/opentv']) {
  test(prefix + ' client request and response contracts', async t => {
    const { app } = await fixture(t);
    async function json<T>(path: string, schema: z.ZodType<T>, status = 200, method = 'GET', body?: unknown) {
      const res = await app.request(prefix + path, {
        method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(res.status, status, method + ' ' + path);
      assert.match(res.headers.get('content-type') ?? '', /^application\/json\b/);
      return schema.parse(await res.json());
    }

    if (prefix === '/api') {
      await json('/remake/sessions', z.object({ sessions: z.tuple([]) }));
      // Reject invalid requests locally, before wallet access or a model download.
      await json('/billing/recharge', z.object({ error: z.literal('invalid_selection') }), 400, 'POST', {});
      await json('/voice-companion/local-models/download', z.object({
        ok: z.literal(false), error: z.literal('missing model id'),
      }), 400, 'POST', {});
    }
    await json('/health?media=0', z.object({ ok: z.literal(true), version: text, projectsDir: text }));
    await json('/settings', z.object({ settings: z.object({
      defaultModels: z.object({ text, image: text, video: text, audio: text }),
      defaultAgent: z.object({ agentId: text }), permissionMode: text, telemetryEnabled: z.boolean(),
    }) }));
    const input = { name: 'Project A', aspectRatio: '9:16', tags: ['test'] };
    const created = await json('/projects', z.object({ project, canvas }), 201, 'POST', input);
    const { id, activeCanvasId } = created.project;
    assert.equal(created.project.name, input.name);
    assert.equal(created.project.aspectRatio, input.aspectRatio);
    assert.deepEqual(created.project.tags, input.tags);
    assert.equal(created.canvas.projectId, id);
    assert.equal(created.canvas.id, activeCanvasId);
    const list = await json('/projects', z.object({ projects: z.array(project) }));
    assert.deepEqual(list.projects, [created.project]);
    await json('/jobs?projectId=' + id, z.object({ jobs: z.array(z.object({ id: text, status: text })) }));

    const path = '/projects/' + id + '/canvases/' + activeCanvasId;
    const change = { name: 'Scene 2', expectedRevision: created.canvas.revision };
    const updated = await json(path, z.object({ canvas }), 200, 'PUT', change);
    assert.equal(updated.canvas.name, change.name);
    assert.notEqual(updated.canvas.revision, change.expectedRevision);
    assert.deepEqual(await json(path, z.object({ canvas })), updated);
    const failure = z.object({ error: text });
    await json(path, failure, 409, 'PUT', change);
    await json('/projects/missing/canvases', failure, 404);
  });
}
