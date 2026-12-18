import { BRAND } from '../../shared/brand.ts';
import type { ChildProcess } from 'node:child_process';

// Only the spawned child can establish readiness. A separate HTTP server may
// have won the port between the bind probe and the child's listen().
export function waitForSidecar(child: ChildProcess, origin: string, timeoutMs = 45_000, signal?: AbortSignal) {
  return new Promise<{ url: string; apiToken?: string }>((resolve, reject) => {
    let ready = { url: origin, apiToken: undefined as string | undefined };
    const finish = (error?: Error) => {
      clearTimeout(timer);
      clearTimeout(slow);
      signal?.removeEventListener('abort', aborted);
      child.off('message', message);
      child.off('error', finish);
      child.off('exit', exited);
      child.off('disconnect', exited);
      if (error) reject(error);
      else resolve(ready);
    };
    const message = (value: unknown) => {
      if (!value || typeof value !== 'object' || !('type' in value) || value.type !== 'opentv:ready') return;
      const url = 'url' in value && typeof value.url === 'string' ? value.url : '';
      const parsed = URL.parse(url);
      if (origin ? url !== origin : !parsed || parsed.origin !== url || parsed.protocol !== 'http:' ||
          parsed.hostname !== '127.0.0.1' || !Number(parsed.port)) return finish(new Error('Unexpected backend origin'));
      ready = { url, apiToken: 'apiToken' in value && typeof value.apiToken === 'string' ? value.apiToken : undefined };
      finish();
    };
    const aborted = () => finish(new Error('Sidecar startup cancelled'));
    const slow = setTimeout(() => console.warn('[opentv-sidecar] still waiting for startup after 10s'), 10_000);
    const exited = () => finish(new Error(`${BRAND.displayName} backend exited before becoming ready.`));
    const timer = setTimeout(() => finish(new Error(`${BRAND.displayName} backend readiness timed out.`)), timeoutMs);
    child.on('message', message);
    child.once('error', finish);
    child.once('exit', exited);
    child.once('disconnect', exited);
    if (signal?.aborted) aborted();
    else signal?.addEventListener('abort', aborted, { once: true });
  });
}
