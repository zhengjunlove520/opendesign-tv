import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('Studio defers voice and local models through shutdown and guarded requests', async t => {
  const loaded: string[] = [];
  const hooks = registerHooks({
    load(url, context, next) {
      const file = url.match(/\/server\/(voice-companion|local-models|freefall-engine)\.ts$/);
      if (file) loaded.push(file[1]);
      return next(url, context);
    },
  });
  t.after(() => hooks.deregister());
  const { createServer } = await import('./fixtures/server.ts');
  const home = await mkdtemp(join(tmpdir(), 'studio-voice-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const options = { projectsDir: join(home, 'projects'), configPath: join(home, 'config.json'), enableWatcher: false };
  const idle = await createServer(options);
  await idle.close();
  assert.deepEqual(loaded, []);
  const server = await createServer(options);
  t.after(() => server.close());
  const send = (origin: string) => server.app.request('/api/voice-companion/transcribe', {
    method: 'POST', headers: { origin, 'content-type': 'audio/wav' }, body: new Uint8Array(44),
  });
  assert.equal((await send('https://other.example')).status, 403);
  assert.deepEqual(loaded, []);
  const responses = await Promise.all([send('http://localhost'), send('http://localhost')]);
  for (const response of responses) assert.deepEqual(await response.json(), { text: '', ms: 0 });
  assert.deepEqual(loaded.sort(), ['freefall-engine', 'local-models', 'voice-companion']);
});

test('closing during a rejected voice import still finishes shutdown', async t => {
  const { Hono } = await import('hono');
  const { mountLazyVoice } = await import('../server/lazy-voice.ts');
  const loading = Promise.withResolvers<void>();
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (!specifier.endsWith('/voice-companion.ts')) return next(specifier, context);
      loading.resolve();
      return { shortCircuit: true, url: 'data:text/javascript,await 0;throw Error("voice unavailable")' };
    },
  });
  t.after(() => hooks.deregister());
  const app = new Hono();
  app.onError((_error, c) => c.text('unavailable', 500));
  const { stopLocalModelProcesses } = mountLazyVoice(app, {} as Parameters<typeof mountLazyVoice>[1], {});
  const request = app.request('/api/voice-companion/status');
  await loading.promise;
  await stopLocalModelProcesses();
  assert.equal((await request).status, 500);
});
