import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { artifactPrefixes, channelOf, needsCompatCopies, platforms, releaseArtifactPrefix, releaseTag, type Manifest } from './manifest.ts';
import { BRAND } from '../../shared/brand.ts';
import { compareVersions } from '../../shared/desktop-version.ts';
export { compareVersions };

export type Rollout = number | { mac: number; windows: number };

export function rollout(input?: string, mac?: string, windows?: string): Rollout | undefined {
  if (!mac && !windows) return stagingPercentage(input);
  if (input || !mac || !windows) throw new Error('Supply both OS percentages or one common percentage');
  const perOS = (value: string) => value === '0' ? 0 : stagingPercentage(value)!;
  return { mac: perOS(mac), windows: perOS(windows) };
}

export function partial(value?: Rollout) {
  return typeof value === 'object' ? value.mac < 100 || value.windows < 100 : value !== undefined && value < 100;
}

export function setFloor(manifest: Manifest, value?: string) {
  if (!value) return;
  if (value === 'clear') {
    delete manifest.minVersion;
    return;
  }
  if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+)*)?$/.test(value) ||
      value.length > 64 || compareVersions(value, manifest.version) > 0) {
    throw new Error('min_version must be a valid version at or below the promoted release');
  }
  manifest.minVersion = value;
}

export function isLatestRelease(manifest: Manifest, releases: { tag_name: string; prerelease: boolean; draft: boolean }[]) {
  return !releases.some(release => !release.draft && releaseTag.test(release.tag_name) &&
    channelOf(release) === manifest.channel && compareVersions(release.tag_name, manifest.version) > 0);
}

export function stagingPercentage(input = '') {
  if (!input) return undefined;
  if (!/^(?:[1-9]\d?|100)$/.test(input)) throw new Error('staging_percentage must be an integer from 1 to 100');
  return Number(input);
}

const feedPrefix = BRAND.internal.updateFeedCompatArtifactPrefix;
const updaterPayload = /-(?:win-x64-setup\.exe|mac-(?:arm64|x64)\.zip)$/;

export function downloadPrefixes(manifest: Manifest) {
  const prefix = releaseArtifactPrefix(manifest.files);
  // A newer release may be synced by an older checkout. On rollback, retain
  // the current download aliases even when the archive already uses the old name.
  return needsCompatCopies(prefix, manifest.version) ? [prefix, BRAND.artifactPrefix] : [BRAND.artifactPrefix];
}

export function compatFeedAssetName(fileName: string, version: string, brandPrefix?: string, compatPrefix = feedPrefix) {
  const prefix = brandPrefix ?? artifactPrefixes().find(p => fileName.startsWith(`${p}-${version}-`));
  if (!prefix || !needsCompatCopies(prefix, version, compatPrefix) || !fileName.startsWith(`${prefix}-${version}-`)) return fileName;
  return compatPrefix + fileName.slice(prefix.length);
}

export function compatPayloadPairs(manifest: Manifest, brandPrefix = releaseArtifactPrefix(manifest.files), compatPrefix = feedPrefix) {
  const { version, files } = manifest;
  return files.flatMap(file => {
    const name = compatFeedAssetName(file.name, version, brandPrefix, compatPrefix);
    if (name === file.name || !updaterPayload.test(file.name.replace(/\.blockmap$/, ''))) return [];
    if (!name.endsWith('.blockmap') && !files.some(f => f.name === file.name + '.blockmap')) {
      throw new Error('Missing updater blockmap for ' + file.name);
    }
    const url = new URL(name, file.url);
    return [{
      sourceKey: new URL(file.url).pathname.slice(1), compatKey: url.pathname.slice(1),
      compatUrl: url.href, size: file.size, sha256: file.sha256,
    }];
  });
}

export function latestAliasPrefixes(brandPrefix: string | string[] = BRAND.artifactPrefix, compatPrefix = feedPrefix) {
  return [...new Set([compatPrefix].concat(brandPrefix).filter(Boolean))];
}

export function latestAliasNames(channel: string, platformId: string, suffix: string,
  brandPrefix: string | string[] = BRAND.artifactPrefix, compatPrefix = feedPrefix) {
  const names = new Set(latestAliasPrefixes(brandPrefix, compatPrefix).map(prefix => prefix + suffix));
  // Older READMEs linked directly to these three unversioned stable downloads.
  if (channel === 'stable' && ['mac-arm64', 'mac-x64', 'win-x64'].includes(platformId)) names.add('OpenTV' + suffix);
  return [...names];
}

export function channelFeed(source: string, manifest: Manifest, percentage?: number, brandPrefix = releaseArtifactPrefix(manifest.files)) {
  const doc = parseDocument(source);
  const files = doc.get('files');
  if (doc.errors.length || !isSeq(files) || !files.items.length) throw new Error('Invalid updater YAML');
  if (doc.get('version') !== manifest.version || doc.has('stagingPercentage') || doc.has('minVersion') || doc.has('packages')) {
    throw new Error('Invalid version or policy in versioned updater feed');
  }
  const fields = [doc.get('path', true), ...files.items.map(item => isMap(item) && item.get('url', true))];
  // Replace only the scalar contents so indentation, quoting, checksums and
  // release notes survive byte-for-byte, even for merged multi-arch feeds.
  const edits = fields.map(field => {
    if (!isScalar(field) || typeof field.value !== 'string' || !field.range || !manifest.files.some(f => f.name === field.value) ||
        !['PLAIN', 'QUOTE_SINGLE', 'QUOTE_DOUBLE'].includes(field.type ?? '')) {
      throw new Error('Updater path or url must name a verified release asset');
    }
    const quote = field.type === 'PLAIN' ? 0 : 1;
    const name = compatFeedAssetName(field.value, manifest.version, brandPrefix);
    if (name !== field.value && !updaterPayload.test(field.value)) {
      throw new Error('No compatibility copy for updater asset: ' + field.value);
    }
    return { start: field.range[0] + quote, end: field.range[1] - quote, name };
  });
  for (const { start, end, name } of edits.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + manifest.version + '/' + name + source.slice(end);
  }
  // Omit the field for full coverage. The updater uses a strict < comparison.
  if (percentage === 100) percentage = undefined;
  if (percentage !== undefined || manifest.minVersion) {
    if (!isMap(doc.contents) || doc.contents.flow || !doc.contents.range) throw new Error('Expected a block updater feed');
    const at = doc.contents.range[0];
    const stage = percentage === undefined ? '' : 'stagingPercentage: ' + (percentage === 0 ? 0 : stagingPercentage(String(percentage))) + '\n';
    const floor = manifest.minVersion ? 'minVersion: ' + JSON.stringify(manifest.minVersion) + '\n' : '';
    return source.slice(0, at) + stage + floor + source.slice(at);
  }
  return source;
}

export function channelObjects(manifest: Manifest, files: string, percentage?: Rollout, brandPrefix?: string) {
  const prefixes = brandPrefix ?? downloadPrefixes(manifest);
  const root = `${BRAND.internal.updateFeedPrefix}/${manifest.channel}`;
  const copies = platforms.flatMap(platform => {
    const file = manifest.files.find(f => f.platform === platform.id);
    if (!file) return [];
    const names = latestAliasNames(manifest.channel, platform.id, platform.suffix, prefixes);
    return names.map(name => ({
      source: new URL(file.url).pathname.slice(1),
      key: `${root}/latest/${name}`,
      headers: {
        contentType: 'application/octet-stream',
        cacheControl: 'max-age=300',
        contentDisposition: `attachment; filename="${file.name}"`,
      },
    }));
  });
  const feeds = ['latest-mac.yml', 'latest.yml'].flatMap(name => {
    if (!manifest.files.some(f => f.name === name)) {
      // Older test releases shipped installers only.
      if (manifest.channel === 'test') return [];
      throw new Error(`Missing updater feed: ${name}`);
    }
    return [{
      name, key: `${root}/${name}`,
      body: channelFeed(readFileSync(join(files, name), 'utf8'), manifest,
        typeof percentage === 'object' ? (name === 'latest.yml' ? percentage.windows : percentage.mac) : percentage, brandPrefix),
      headers: { contentType: 'application/yaml', cacheControl: 'no-cache' },
    }];
  });
  if (percentage !== undefined && feeds.length !== 2) throw new Error('Staged rollouts require both updater feeds');
  return { copies, feeds };
}
