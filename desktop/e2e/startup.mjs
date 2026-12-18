import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkBudgets } from '../scripts/budgets.cjs';

// The public 0.1.2 installer predates layout.json and the larger Chromium pool.
// Candidate rehearsals always exercise the full contract, even at the same version.
export function packagedChecks(version, publicVersion) {
  return version === '0.1.2' && publicVersion === version
    ? { streams: 1, layout: false }
    : { streams: 8, layout: true };
}

export async function checkLoopbackConnections(page, streams = 8) {
  const status = await page.evaluate(async count => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const { signal } = controller;
    try {
      const streams = await Promise.all(Array.from({ length: count }, async () => {
        const response = await fetch('/api/events', { signal });
        if (!response.ok || !response.body) throw new Error('Expected an event stream');
        const reader = response.body.getReader();
        if ((await reader.read()).done) throw new Error('Stream ended early');
        return reader;
      }));
      const health = await fetch('/api/health?media=0', { signal });
      await Promise.all(streams.map(reader => reader.cancel()));
      return health.status;
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }, streams);
  assert.equal(status, 200);
}

export function rssKiB(pid, platform = process.platform, run = execFileSync) {
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Expected a positive process ID');
  const options = { encoding: 'utf8', timeout: 10_000, windowsHide: true };
  let sample;
  if (platform === 'win32') {
    sample = run('pwsh', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-Process -Id ${pid} -ErrorAction Stop).WorkingSet64`], options).trim();
  } else if (platform === 'darwin') {
    sample = run('ps', ['-o', 'rss=', '-p', String(pid)], options).trim();
  } else {
    const status = readFileSync('/proc/' + pid + '/status', 'utf8');
    sample = status.match(/^VmRSS:\s+(\d+)/m)?.[1];
  }
  assert.ok(/^\d+$/.test(sample) && Number(sample) > 0, 'Missing RSS for PID ' + pid);
  return platform === 'win32' ? Number(sample) / 1024 : Number(sample);
}

export async function sampleMemory({ page, runtime }, label, read = rssKiB) {
  // Installed builds disable the Node inspector. Query Chromium for this
  // browser's renderer PIDs and use the same platform counter for both roles.
  const session = await page.context().browser().newBrowserCDPSession();
  try {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    const rendererKiB = processInfo.filter(p => p.type === 'renderer')
      .reduce((sum, p) => sum + read(p.id), 0);
    const sidecar = label.endsWith('-canvas') ? 'canvasSidecarMiB' : 'sidecarMiB';
    checkBudgets(label, { [sidecar]: Math.ceil(read(runtime.pid) / 1024), rendererMiB: Math.ceil(rendererKiB / 1024) });
  } finally {
    await session.detach();
  }
}
