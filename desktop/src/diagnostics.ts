import { randomInt } from 'node:crypto';
import { lstatSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';

export function incidentId() {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const group = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');
  return group() + '-' + group();
}

export function dumps(dir: string, errors: string[] = [], depth = 2) {
  const list: Array<{ file: string; size: number; time: number }> = [];
  try {
    if (!lstatSync(dir).isDirectory()) throw new Error();
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && depth) list.push(...dumps(file, errors, depth - 1));
      if (!entry.isFile() || !entry.name.endsWith('.dmp')) continue;
      try {
        const stat = lstatSync(file);
        if (stat.isFile()) list.push({ file, size: stat.size, time: stat.mtimeMs });
      } catch { errors.push('dump_unreadable'); }
    }
  } catch { errors.push('crashpad_unavailable'); }
  return list.sort((a, b) => b.time - a.time).slice(0, 30);
}

export const softwareRenderingMarker = 'software-rendering-once';

export function consumeSoftwareRendering(logs: string) {
  // Only apply the one-shot choice if it can be consumed before app.ready.
  try {
    unlinkSync(path.join(logs, softwareRenderingMarker));
    return true;
  } catch { return false; }
}

export async function createDesktopArchive(options: import('./diagnostic-archive.ts').ArchiveOptions) {
  const archive = await import('./diagnostic-archive.ts');
  return archive.createDesktopArchive(options);
}
