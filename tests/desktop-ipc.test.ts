import { once } from 'node:events';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import JSZip from 'jszip';
import { desktopFailure, desktopFault, desktopRequest } from '../server/desktop-diagnostics.ts';
import { createServer } from '../server/index.ts';

function mockParent(t: TestContext, send: (message: unknown, done: () => void) => void) {
  const previous = process.env.OPENTV_DESKTOP_APP;
  process.env.OPENTV_DESKTOP_APP = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.OPENTV_DESKTOP_APP;
    else process.env.OPENTV_DESKTOP_APP = previous;
  });
  for (const [key, value] of Object.entries({ connected: true, send })) {
    const descriptor = Object.getOwnPropertyDescriptor(process, key);
    Object.defineProperty(process, key, { value, configurable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(process, key, descriptor);
      else Reflect.deleteProperty(process, key);
    });
  }
}

test('sidecar startup failure waits for the IPC write but cannot hang on an unresponsive parent', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let complete!: () => void;
  let sent: unknown;
  mockParent(t, (message, done) => { sent = message; complete = done; });
  let finished = false;
  const flush = async () => {
    await desktopFault('startup_failed', new TypeError('private'));
    finished = true;
  };
  const pending = flush();
  await Promise.resolve();
  assert.equal(finished, false);
  assert.match(JSON.stringify(sent), /startup_failed.*TypeError/);
  assert.doesNotMatch(JSON.stringify(sent), /private/);
  complete();
  await pending;
  finished = false;
  const stalled = flush();
  t.mock.timers.tick(199);
  await Promise.resolve();
  assert.equal(finished, false);
  t.mock.timers.tick(1);
  await stalled;
  assert.equal(finished, true);
});

test('desktop IPC requests the full diagnostics archive over a JSON loopback POST', async t => {
  const root = await mkdtemp(join(tmpdir(), 'opentv-desktop-ipc-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const handle = await createServer({
    port: 0, host: '127.0.0.1', projectsDir: join(root, 'projects'), configPath: join(root, 'config.json'),
    templatesPath: join(root, 'templates.json'), enableWatcher: false, tracking: { spmA: null },
  });
  t.after(() => handle.close());
  const { port } = await handle.listen(0);
  // The exporter includes recent-events.json only when there are recorded failures.
  const missing = await fetch('http://127.0.0.1:' + port + '/api/projects/missing/canvases');
  assert.equal(missing.status, 404);
  await missing.body?.cancel();
  let request;
  handle.server.on('request', req => {
    request = [req.socket.remoteAddress, req.headers.host, req.method, req.url, req.headers['content-type']];
  });
  let reply: { id: string; data: string } | undefined;
  mockParent(t, (message, done) => { reply = message as typeof reply; done(); });
  await desktopRequest(port, { type: 'diagnostics', id: 'roundtrip', client: { locale: 'zh-CN' } });
  assert.deepEqual(request, ['127.0.0.1', '127.0.0.1:' + port, 'POST', '/api/diagnostics/export', 'application/json']);
  assert.equal(reply?.id, 'roundtrip');
  const zip = await JSZip.loadAsync(Buffer.from(reply!.data, 'base64'));
  for (const name of ['health', 'settings', 'providers-redacted', 'agents', 'account-redacted', 'jobs', 'recent-events', 'client']) {
    assert.ok(zip.file(name + '.json'), name);
  }
  assert.equal(JSON.parse(await zip.file('client.json')!.async('string')).locale, 'zh-CN');
});

test('authenticated desktop diagnostics bypass the environment proxy', async t => {
  const { createServer } = await import('node:http');
  let authorized = false;
  const server = createServer((req, res) => {
    authorized = req.headers['x-opentv-token'] === 'fixture' && req.url === '/api/diagnostics/export';
    res.end('fixture');
  });
  server.listen(0, '127.0.0.1');
  t.after(() => { server.close(); });
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const proxy = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected global fetch'); });
  await desktopRequest(address.port, { type: 'diagnostics', id: 'auth' }, 'fixture');
  assert.equal(proxy.mock.callCount(), 0);
  assert.equal(authorized, true);
});

test('only watchdog diagnostics forward a bounded stall measurement to the shell', t => {
  const messages: unknown[] = [];
  mockParent(t, (message, done) => { messages.push(message); done(); });
  const event = { ts: new Date(12345).toISOString(), scope: 'server_error', errorCategory: 'timeout', durationMs: 2501, route: '/private' } as const;
  desktopFailure({ ...event, code: 'event_loop_stall' });
  desktopFailure({ ...event, code: 'private' });
  assert.deepEqual(JSON.parse(JSON.stringify(messages)), [
    { type: 'diagnostic', scope: 'server_error', category: 'timeout', stallMs: 2501, stallSince: 12345 },
    { type: 'diagnostic', scope: 'server_error', category: 'timeout' },
  ]);
});
