import { BRAND } from '../../shared/brand.ts';
import { randomUUID } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import http from 'node:http';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';

// The parent may itself have started with NODE_USE_ENV_PROXY and no bypass.
// A one-off agent keeps managed health checks off its global proxy dispatcher.
export async function checkServerHealth(origin: string, pid?: number): Promise<boolean> {
  try {
    const url = new URL(`${origin}/api/health?media=0`);
    const signal = AbortSignal.timeout(2500);
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      // Only an unmanaged development API can be remote.
      if (pid !== undefined) return false;
      const response = await fetch(url, { signal, cache: 'no-store' });
      await response.body?.cancel();
      return response.ok;
    }
    return await new Promise<boolean>((resolve, reject) => {
      http.get(url, { agent: false, signal }, response => {
        response.on('error', reject);
        const ok = response.statusCode !== undefined && response.statusCode >= 200 && response.statusCode < 300;
        if (!ok || pid === undefined) {
          response.resume();
          return resolve(ok);
        }
        // A different process may have claimed the port between bind and spawn.
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          body += chunk;
          if (body.length > 64 * 1024) {
            resolve(false);
            response.destroy();
          }
        });
        response.on('end', () => {
          try {
            const status = JSON.parse(body);
            resolve(status?.ok === true && status.pid === pid);
          } catch {
            resolve(false);
          }
        });
      }).on('error', reject);
    });
  } catch {
    // fail-open: report an unreachable server as unavailable.
    return false;
  }
}

const HEALTH_POLL_INTERVALS_MS = [40, 80, 120, 180, 250] as const;

// An external development API has no parent IPC channel.
export async function waitForDevServer(origin: string, signal?: AbortSignal) {
  const timeoutMs = 45_000;
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (await checkServerHealth(origin)) return;
    const waitMs = HEALTH_POLL_INTERVALS_MS[Math.min(attempt, HEALTH_POLL_INTERVALS_MS.length - 1)]!;
    attempt += 1;
    await new Promise(resolve => setTimeout(resolve, waitMs));
  }

  throw new Error(`${BRAND.displayName} backend did not become ready within ${Math.round(timeoutMs / 1000)}s.`);
}

export function readSidecarRss(child: ChildProcess | null): Promise<number | undefined> {
  if (!child?.connected) return Promise.resolve(undefined);
  return new Promise(resolve => {
    const finish = (rss?: number) => {
      clearTimeout(timer);
      child.off('message', message);
      resolve(rss);
    };
    const message = (value: unknown) => {
      if (value && typeof value === 'object' && 'type' in value && value.type === 'opentv:rss' &&
          'rss' in value && typeof value.rss === 'number' && Number.isSafeInteger(value.rss) && value.rss > 0) {
        finish(value.rss);
      }
    };
    const timer = setTimeout(finish, 1500);
    child.on('message', message);
    try {
      child.send('opentv:rss', error => { if (error) finish(); });
    } catch { finish(); }
  });
}

export function sidecarArchive(child: ChildProcess | null, client?: unknown): Promise<Buffer | undefined> {
  if (!child?.connected) return Promise.resolve(undefined);
  return new Promise(resolve => {
    const id = randomUUID();
    const timer = setTimeout(done, 3500);
    function done(data?: Buffer) {
      clearTimeout(timer);
      child!.off('message', receive);
      child!.off('exit', exited);
      resolve(data);
    }
    function exited() { done(); }
    function receive(value: unknown) {
      const reply = value as { type?: string; id?: string; data?: string };
      if (reply?.type !== 'archive' || reply.id !== id) return;
      done(typeof reply.data === 'string' && reply.data.length < 3_000_000 ? Buffer.from(reply.data, 'base64') : undefined);
    }
    child.on('message', receive);
    child.once('exit', exited);
    try { child.send({ type: 'diagnostics', id, client }, error => { if (error) done(); }); }
    catch { done(); }
  });
}

export function forwardLogs(stream: Readable, prefix: string) {
  // Read whole lines so a credential split across two pipe chunks is still masked.
  createInterface({ input: stream, crlfDelay: Infinity }).on('line', line => {
    const safe = line
      .replace(/(\bBearer\s+|["']?(?:api[_-]?key|controlKey|runtimeKey|access_token|refresh_token)["']?\s*[:=]\s*["']?)[^\s"']+/gi, '$1[redacted]')
      .replace(/\b(?:sk-|eyJ|AIza|fal_|amr_|vela_)[\w./+=:-]+/g, '[redacted]');
    process.stderr.write(prefix + safe + '\n');
  });
}
