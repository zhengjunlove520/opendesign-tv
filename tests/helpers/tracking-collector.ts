import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

interface MockCollectorBatch {
  schema_version: number;
  spmA: string | number;
  batch: Array<{
    id: string;
    type: string;
    event?: string;
    identity?: {
      anonymous_id?: string | null;
      user_id?: string | null;
      session_id?: string | null;
      device_id?: string | null;
    };
    context?: {
      custom?: Record<string, unknown>;
      device?: Record<string, unknown>;
      environment?: string;
      app_version?: string;
      sdk?: { name?: string; version?: string };
      page?: { path?: string; url?: string; locale?: string };
      attribution?: Record<string, unknown>;
    };
    properties?: Record<string, unknown>;
  }>;
}

interface MockCollectorHandle {
  url: string;
  batches: MockCollectorBatch[];
  events: MockCollectorBatch['batch'];
  reset: () => void;
  close: () => Promise<void>;
}

export async function startMockCollector(): Promise<MockCollectorHandle> {
  const batches: MockCollectorBatch[] = [];
  const events: MockCollectorBatch['batch'] = [];

  const server: Server = createHttpServer((req, res) => {
    const origin = req.headers.origin;
    const corsHeaders: Record<string, string> = origin
      ? {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
          Vary: 'Origin',
        }
      : {};

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders);
      res.end();
      return;
    }

    if (req.method !== 'POST' || req.url !== '/t/events') {
      res.writeHead(404, { 'Content-Type': 'application/json', ...corsHeaders });
      res.end(JSON.stringify({ error: 'Not found' }));
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const payload = JSON.parse(raw) as MockCollectorBatch;
        batches.push(payload);
        const batchList = Array.isArray(payload.batch) ? payload.batch : [];
        events.push(...batchList);

        res.writeHead(200, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(
          JSON.stringify({
            schema_version: 1,
            request_id: randomUUID(),
            results: batchList.map((item, index) => ({
              index,
              id: item.id,
              status: 'accepted',
            })),
          }),
        );
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json', ...corsHeaders });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${addr.port}/t/events`,
    batches,
    events,
    reset: () => {
      batches.length = 0;
      events.length = 0;
    },
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

export async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 8_000,
  intervalMs = 50,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  assert.ok(predicate(), `Condition not met within ${timeoutMs}ms`);
}

export function assertTurnMetrics(all: MockCollectorHandle['events']) {
  const streamed = all.find(e => e.identity?.session_id === 'trace-first')?.properties;
  assert.ok(Number.isInteger(streamed?.ttft_ms) && Number(streamed?.ttft_ms) >= 0 &&
    Number(streamed?.ttft_ms) <= Number(streamed?.duration_ms));
  assert.ok(all.filter(e => e.properties !== streamed).every(e => !('ttft_ms' in (e.properties ?? {}))));
  for (const event of all) {
    assert.equal(typeof event.properties?.turn_id, 'string');
    assert.equal(typeof event.properties?.tool_call_count, 'number');
    assert.equal(typeof event.properties?.attachment_count, 'number');
    assert.equal(typeof event.properties?.is_work_modified, 'boolean');
    assert.equal(typeof event.properties?.had_choice_card, 'boolean');
    assert.equal(typeof event.properties?.had_approval_card, 'boolean');
    assert.ok(Number(event.properties?.duration_ms) >= 0);
  }
}
