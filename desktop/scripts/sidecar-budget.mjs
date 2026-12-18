import { fork } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkBudgets } from './budgets.cjs';
import { readSidecarRss } from '../src/sidecar-network.ts';
import { waitForSidecar } from '../src/sidecar-ipc.ts';
import { findFreePort } from '../src/sidecar.ts';

export async function checkSidecarBudget(entry, root = tmpdir()) {
  const port = await findFreePort();
  const home = await mkdtemp(join(root, 'opentv-startup-'));
  let failure;
  try {
    const start = performance.now();
    const child = fork(entry, [], {
      cwd: home, execArgv: [],
      env: {
        HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot, PATH: '',
        // Exercise the supervised desktop path, including the Windows native helpers.
        OPENTV_PARENT_PID: String(process.pid),
        TMPDIR: home, TMP: home, TEMP: home, PORT: String(port), CI: 'true',
        OPENTV_TELEMETRY: '0', OPENTV_DESKTOP_APP: '1', OPENTV_PROJECTS_DIR: join(home, 'projects'),
      },
    });
    // close also fires after a spawn error and waits for any remaining handles.
    const closed = new Promise(resolve => child.once('close', resolve));
    try {
      await waitForSidecar(child, 'http://127.0.0.1:' + port, 10_000);
      const sidecarMs = Math.ceil(performance.now() - start);
      checkBudgets('desktop-sidecar', { sidecarMs, sidecarMiB: Math.ceil(await readSidecarRss(child) / 2 ** 20) });
    } catch (error) {
      failure = error;
    }
    const kill = setTimeout(() => child.kill('SIGKILL'), 5000);
    if (child.connected) child.send('opentv:shutdown', () => {});
    const code = await closed;
    clearTimeout(kill);
    if (code !== 0) failure ??= new Error('Sidecar did not shut down cleanly');
  } catch (error) {
    failure ??= error;
  }
  // Windows can keep file handles open briefly after the process has exited.
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    .catch(error => { failure ??= error; });
  if (failure) throw failure;
}
