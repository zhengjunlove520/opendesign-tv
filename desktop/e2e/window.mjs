import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const windowSource = fileURLToPath(new URL('./window.swift', import.meta.url));
// Cold Swift compilation on hosted Intel runners can take longer than a quit.
export const COMPILE_TIMEOUT = 180_000;
// Child processes such as the Playwright runner find the same binary by content.
export const windowBinary = (root = tmpdir()) => join(root, 'otv-window-' + createHash('sha256')
  .update(readFileSync(windowSource)).update(process.arch).digest('hex').slice(0, 16), 'window');

export function run(file, args, timeout) {
  return new Promise((resolve, reject) => {
    // Asynchronous, so the caller keeps draining the app's stderr meanwhile.
    execFile(file, args, { timeout, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve();
    });
  });
}

const compiled = new Map();
// Compile window.swift once per test run, separately from any quit deadline.
// Only the process that compiled the binary removes it on exit.
export function windowTool({ root = tmpdir(), exec = run, timeout = COMPILE_TIMEOUT } = {}) {
  const binary = windowBinary(root);
  if (compiled.has(binary)) return compiled.get(binary);
  if (existsSync(binary)) return Promise.resolve(binary);
  const pending = (async () => {
    const dir = dirname(binary);
    mkdirSync(dir, { recursive: true });
    const staging = mkdtempSync(join(dir, 'build-'));
    try {
      await exec('xcrun', ['swiftc', '-O', windowSource, '-o', join(staging, 'window')], timeout);
      renameSync(join(staging, 'window'), binary);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      throw error;
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
    process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
    return binary;
  })();
  compiled.set(binary, pending);
  pending.catch(() => compiled.delete(binary));
  return pending;
}

export async function windowAction(pid, executablePath, action, timeout, { exec = run, ...options } = {}) {
  const binary = await windowTool({ exec, ...options });
  await exec(binary, [String(pid), executablePath, action], timeout);
}
