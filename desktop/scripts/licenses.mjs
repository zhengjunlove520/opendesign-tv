import { BRAND } from '../../shared/brand.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';

function read(file) {
  const text = readFileSync(file, 'utf8').trim();
  if (!text) throw new Error(`Empty license or metadata file: ${file}`);
  return text;
}

function licenseText(dir, pkg) {
  // These tarballs omit standalone license files.
  // The pi monorepo publishes its MIT text only at the v1.10.0 tag's root.
  if (pkg.name.startsWith('@earendil-works/pi-') && pkg.version === '1.10.0' && pkg.license === 'MIT') {
    return read(join(import.meta.dirname, 'pi.LICENSE'));
  }
  if (pkg.name === 'data-uri-to-buffer' && pkg.version === '4.0.1' && pkg.license === 'MIT') {
    const text = read(join(dir, 'README.md'));
    if (!text.includes('(The MIT License)')) throw new Error('Missing data-uri-to-buffer README license');
    return text.slice(text.indexOf('(The MIT License)')).replaceAll('&lt;', '<').replaceAll('&gt;', '>');
  }
  if (pkg.name === 'proxy-agent-negotiate' && pkg.version === '1.1.0' && pkg.license === 'MIT') {
    return read(join(import.meta.dirname, 'lazy-val.LICENSE')).replace('Vladimir Krivosheev', 'Nathan Rajlich');
  }
  if (['@aws-sdk/credential-provider-http', '@aws-sdk/credential-provider-login', '@aws-sdk/nested-clients']
    .includes(pkg.name) && pkg.license === 'Apache-2.0') {
    return read(join(dir, '../core/LICENSE'));
  }
  if (pkg.name === 'ignore' && pkg.license === 'MIT') return read(join(dir, 'LICENSE-MIT'));
  if (pkg.name === 'isarray') {
    const text = read(join(dir, 'README.md')).split('## License')[1]?.trim();
    if (!text) throw new Error('Missing isarray README license');
    return text;
  }
  if (pkg.name === 'lazy-val' && pkg.version === '1.0.5' && pkg.license === 'MIT') {
    // Standard MIT text with the author credited in the published package.json.
    return read(join(import.meta.dirname, 'lazy-val.LICENSE'));
  }

  if (pkg.name === 'lightningcss-wasm' && pkg.version === '1.33.0' && pkg.license === 'MPL-2.0') {
    // https://github.com/parcel-bundler/lightningcss/blob/v1.33.0/LICENSE
    return read(join(import.meta.dirname, 'lightningcss-wasm.LICENSE'));
  }
  if (pkg.name === 'napi-wasm' && pkg.version === '1.1.3' && pkg.license === 'MIT') {
    // Bundled by lightningcss-wasm. Credit the author from the published package.json.
    return read(join(import.meta.dirname, 'napi-wasm.LICENSE'));
  }

  // Include separately licensed assets (e.g. bundled fonts and icons), but
  // leave nested npm packages to their own lockfile entries.
  const files = readdirSync(dir, { recursive: true }).filter(file =>
    !file.split(sep).includes('node_modules') &&
    /(?:^|[-.])(licen[cs]e|copying|notices?|ofl)(?:\.(txt|md|markdown))?$/i.test(basename(file))
  ).sort();
  if (!files.some(file => /^(licen[cs]e|copying)(\.|$)/i.test(file))) {
    throw new Error(`Missing license for ${pkg.name}`);
  }
  const texts = files.map(file => `${file.split(sep).join('/')}\n\n${read(join(dir, file))}`);
  if (pkg.name === 'pako') {
    // LICENSE covers the MIT wrapper. The zlib port carries a separate notice.
    const notice = read(join(dir, 'lib/zlib/deflate.js')).match(/(?:^\/\/.*\r?\n)+/m)?.[0];
    if (!notice?.includes('This notice may not be removed')) throw new Error('Missing pako zlib notice');
    texts.push(notice.trim());
  }
  return texts.join('\n\n');
}

// Include the full production closure, even if the bundlers tree-shake some modules.
// The desktop lock also covers electron-updater, which is external to esbuild.
export function generateLicenses(desktop) {
  const licenses = new Map();
  const proprietary = new Set();
  for (const root of [resolve(desktop, '..'), desktop]) {
    const lock = JSON.parse(read(join(root, 'package-lock.json')));
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!path || entry.dev) continue;
      if (entry.optional && ((entry.os && !entry.os.includes(process.platform)) ||
        (entry.cpu && !entry.cpu.includes(process.arch)))) continue;
      const dir = join(root, path);
      const pkg = JSON.parse(read(join(dir, 'package.json')));
      if (entry.version !== pkg.version || !path.endsWith('/' + pkg.name)) {
        throw new Error(`Installed dependency does not match lockfile: ${path}`);
      }
      const id = `${pkg.name}@${pkg.version}`;
      if (pkg.license === 'UNLICENSED') {
        // Prism has no public license. Keep its notice separate from Vela's permission statement.
        if (id === '@powerformer/prism-client@1.0.1') {
          licenses.set(id, `${id} (UNLICENSED)\n\nProprietary. No public license is granted.`);
          continue;
        }
        if (!['@powerformer/vela-cli', `@powerformer/vela-cli-${process.platform}-${process.arch}`].includes(pkg.name)) {
          throw new Error(`Unrecognized private dependency: ${id}`);
        }
        proprietary.add(id);
      } else {
        licenses.set(id, `${id} (${pkg.license})\n\n${licenseText(dir, pkg)}`);
      }
    }
  }
  if (!licenses.size) throw new Error('No production licenses found');
  const sections = [
    BRAND.displayName + ' desktop — third-party npm licenses',
    'Proprietary, redistributed with permission (专有，经授权再分发)\n' + [...proprietary].sort().join('\n'),
    ...[...licenses.values()].sort(),
  ];
  return sections.join('\n\n' + '='.repeat(72) + '\n\n') + '\n';
}
