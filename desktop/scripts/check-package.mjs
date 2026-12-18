import { appendFile, glob, readdir, stat } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { checkBudgets, limits } from './budgets.cjs';
import baseline from './package-resources.json' with { type: 'json' };

const targets = {
  linux: { resources: 'linux-unpacked/resources', files: { appImage: '.AppImage' } },
  darwin: { resources: 'mac*/*.app/Contents/Resources', files: { dmg: '.dmg', zip: '.zip' } },
  win32: { resources: 'win-unpacked/resources', files: { nsis: '-setup.exe' } },
};

// Group volatile chunk filenames. Keep individual example assets visible so
// e.g. a second copy of a sample video is easy to spot in the job summary.
export async function inventory(resources) {
  const sizes = new Map();
  for (const entry of await readdir(resources, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const name = relative(resources, path).split(sep).join('/');
    if (name !== 'app.asar' && !name.startsWith('app-server/')) continue;
    const key = name.startsWith('app-server/examples/') ? name : name.split('/').slice(0, 2).join('/');
    sizes.set(key, (sizes.get(key) ?? 0) + (await stat(path)).size);
  }
  return Object.fromEntries([...sizes].sort());
}

export async function checkPackage(root, platform, summary, previous = baseline) {
  const { resources, files } = targets[platform];
  const entries = await readdir(root, { withFileTypes: true });
  const rows = [];
  for (const [key, suffix] of Object.entries(files)) {
    const matches = entries.filter(entry => entry.isFile() && entry.name.endsWith(suffix));
    if (!matches.length) throw new Error('Missing ' + suffix);
    for (const entry of matches) rows.push([key, (await stat(join(root, entry.name))).size]);
  }
  const archives = await Array.fromAsync(glob(resources + '/app.asar', { cwd: root }));
  if (archives.length !== 1) throw new Error('Expected one packaged app.asar');
  const current = await inventory(dirname(join(root, archives[0])));
  rows.push(['asar', current['app.asar']]);
  if (summary) {
    const report = ['## Desktop package budgets', '', '| Payload | Bytes | Limit |', '|---|---:|---:|',
      ...rows.map(([key, size]) => `| ${key} | ${size} | ${limits[key]} |`),
      '', '### Resource changes vs Linux reference (bytes)', '', '| Resource | Bytes | Change |', '|---|---:|---:|'];
    for (const name of new Set([...Object.keys(current), ...Object.keys(previous)])) {
      const size = current[name] ?? 0;
      const delta = size - (previous[name] ?? 0);
      const safe = name.replace(/[`|<>\r\n]/g, '_');
      if (delta) report.push(`| \`${safe}\` | ${size} | ${delta > 0 ? '+' : ''}${delta} |`);
    }
    await appendFile(summary, report.join('\n') + '\n');
  }
  for (const [key, size] of rows) checkBudgets(platform, { [key]: size });
}

if (import.meta.main) {
  await checkPackage(join(import.meta.dirname, '../release'), process.platform, process.env.GITHUB_STEP_SUMMARY);
}
