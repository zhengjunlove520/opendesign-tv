import { BRAND } from '../../../../shared/brand.ts';
import type { ChildProcess } from 'node:child_process';
import { studioOrigin } from '../../config.ts';

// Port zero is resolved only by the child's bind. Never trust an unrelated listener.
export function embeddedOrigin(child: ChildProcess, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(failed, timeout);
    function cleanup() {
      clearTimeout(timer);
      child.off('exit', failed);
      child.off('error', failed);
      child.off('message', ready);
    }
    function failed() {
      cleanup();
      reject(new Error('Embedded Studio did not announce its loopback address'));
    }
    function ready(message: { origin?: string }) {
      cleanup();
      try {
        resolve(studioOrigin(message?.origin ?? ''));
      } catch (error) {
        reject(error);
      }
    }
    child.once('exit', failed);
    child.once('error', failed);
    child.once('message', ready);
  });
}

export async function waitForHealth(
  probeHealth: (origin: string, timeout: number) => Promise<{ ok: boolean }>,
  origin: string,
  child: ChildProcess,
  timeoutMs: number,
  getStderr: () => string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let exitInfo: string | null = null;

  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exitInfo = `code=${code ?? 'null'} signal=${signal ?? 'null'}`;
  };
  child.once('exit', onExit);

  try {
    while (Date.now() < deadline) {
      if (exitInfo) {
        const stderrTail = getStderr().trim();
        throw new Error(
          `${BRAND.displayName} server exited before becoming healthy (${exitInfo})${stderrTail ? `: ${stderrTail}` : ''}`,
        );
      }
      const probe = await probeHealth(origin, 1200);
      if (probe.ok) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const stderrTail = getStderr().trim();
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for ${BRAND.displayName} server at ${origin}/api/health${
        stderrTail ? `: ${stderrTail}` : ''
      }`,
    );
  } finally {
    child.off('exit', onExit);
  }
}
