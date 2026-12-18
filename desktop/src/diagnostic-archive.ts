import { lstatSync } from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import type { gpuSnapshot } from './gpu-snapshot.ts';
import { dumps } from './diagnostics.ts';
import { logFiles, maxBytes, redactDesktopText } from './logger.ts';

async function tail(file: string, limit: number) {
  if (!lstatSync(file).isFile()) throw new Error();
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    const data = Buffer.alloc(Math.min(size, limit));
    const { bytesRead } = await handle.read(data, 0, data.length, size - data.length);
    return data.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

const serverFiles = ['health', 'settings', 'providers-redacted', 'agents', 'account-redacted', 'jobs', 'recent-events', 'client'];

export interface ArchiveOptions {
  shipIt?: string; logs: string; crashDumps: string; includeMemory: boolean; incidentId: string; channel: string;
  version: string; gpu?: ReturnType<typeof gpuSnapshot>; marker?: object; sidecar?: Buffer;
}

export async function createDesktopArchive(options: ArchiveOptions) {
  // ZIP support is only needed after the user chooses an export destination.
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const errors: string[] = [];
  if (options.sidecar) {
    try {
      const server = await JSZip.loadAsync(options.sidecar);
      for (const name of serverFiles) {
        const file = server.file(name + '.json');
        if (file) zip.file(file.name, await file.async('nodebuffer'));
      }
    } catch { errors.push('sidecar_archive_invalid'); }
  } else errors.push('sidecar_unavailable');
  for (const name of logFiles) {
    try {
      const data = await tail(path.join(options.logs, name), maxBytes);
      zip.file('logs/' + name, redactDesktopText(data.toString('utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push(name + '_unreadable');
    }
  }
  if (options.shipIt) {
    try {
      const data = await tail(options.shipIt, 64 * 1024);
      const { shipItSignals } = await import('./macInstall.ts');
      const signals = shipItSignals(data.toString('utf8'));
      if (signals.length) zip.file('logs/ShipIt_stderr.log', signals.slice(-256).join('\n'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') errors.push('shipit_unreadable');
    }
  }
  const crashes = dumps(options.crashDumps, errors);
  let remaining = 32 * 1024 * 1024;
  const inventory = [];
  for (const [index, dump] of crashes.entries()) {
    const name = 'crashes/' + (index + 1) + '.dmp';
    let included = false;
    if (options.includeMemory && dump.size <= remaining) {
      try {
        const data = await tail(dump.file, dump.size);
        if (data.toString('ascii', 0, 4) !== 'MDMP') throw new Error();
        zip.file(name, data, { compression: 'STORE' });
        remaining -= data.length;
        included = true;
      } catch { errors.push(name + '_unreadable'); }
    }
    inventory.push({ name, size: dump.size, timestamp: new Date(dump.time).toISOString(), included });
  }
  if (options.marker) zip.file('crash-marker.json', JSON.stringify(options.marker));
  zip.file('desktop-runtime.json', JSON.stringify({
    version: options.version, channel: options.channel, platform: process.platform, arch: process.arch,
    electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
    gpu: options.gpu, dumps: inventory, memory: process.memoryUsage(),
  }, null, 2));
  zip.file('manifest.json', JSON.stringify({
    incidentId: options.incidentId, generatedAt: new Date().toISOString(), errors,
    includesMemory: inventory.some(dump => dump.included),
  }, null, 2));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
