import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { releaseTarget } from './tag.ts';
import { isScalar, parseDocument } from 'yaml';

// A release bump updates the root and desktop npm packages and their locks.
// Propagate that version to the remaining manifests without reformatting them.
const manifests = [
  'packages/opentv/package.json', 'packages/opentv/package-lock.json', 'packages/opentv/open-design.json',
  '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json', '.codex-plugin/plugin.json', '.claude-plugin/marketplace.json',
];

export function versionEdits(root: string, tag?: string) {
  const read = (file: string) => readFileSync(join(root, file), 'utf8');
  const { version: current } = JSON.parse(read('desktop/package.json'));
  const version = tag ? releaseTarget(tag).version : current;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error('Invalid desktop version');
  const files = [...manifests];
  for (const dir of ['', 'desktop/']) {
    if (tag) {
      files.push(dir + 'package.json', dir + 'package-lock.json');
      continue;
    }
    const lock = JSON.parse(read(dir + 'package-lock.json'));
    if (JSON.parse(read(dir + 'package.json')).version !== version ||
        lock.version !== version || lock.packages[''].version !== version) {
      throw new Error(`Update ${dir}package.json and its lockfile to ${version} first`);
    }
  }
  const edits = new Map<string, string>();
  for (const path of files) {
    let source = read(path);
    const json = JSON.parse(source);
    const fields: (string | number)[][] = [['version']];
    if (path.endsWith('package-lock.json')) fields.push(['packages', '', 'version']);
    if (path.endsWith('marketplace.json')) {
      const index = json.plugins.findIndex((entry: { name: string }) => entry.name === 'opentv');
      if (index < 0) throw new Error('Missing opentv marketplace entry');
      fields.push(['plugins', index, 'version']);
    }
    // Edit only the selected JSON string ranges. Protocol and dependency
    // versions in the same documents have independent lifecycles.
    const doc = parseDocument(source, { schema: 'json' });
    if (doc.errors.length) throw new Error(`Invalid manifest: ${path}`);
    const ranges = fields.flatMap(field => {
      const node = doc.getIn(field, true);
      if (!isScalar(node) || !node.range || typeof node.value !== 'string') throw new Error(`Missing version in ${path}`);
      return node.value === version ? [] : [node.range];
    });
    if (!ranges.length) continue;
    for (const [start, end] of ranges.sort((a, b) => b[0] - a[0])) {
      source = source.slice(0, start) + JSON.stringify(version) + source.slice(end);
    }
    edits.set(path, source);
  }
  return edits;
}

if (import.meta.main) {
  for (const [path, source] of versionEdits(process.cwd(), process.argv[2])) {
    writeFileSync(path, source);
    console.log(`Updated ${path}`);
  }
  if (versionEdits(process.cwd()).size) throw new Error('Release manifest versions disagree');
}
