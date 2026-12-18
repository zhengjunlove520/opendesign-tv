import { readFileSync } from 'node:fs';
import { platforms, versionOf, type Manifest } from './manifest.ts';

// Run separately on an internal host. The mirror is asynchronously populated
// and its base URL and any network errors must stay out of public CI logs.
export async function checkMirror(manifest: Manifest, base?: string, request = fetch) {
  if (!base) return ['Mirror check skipped. OPENTV_MIRROR_URL is unset.'];
  if (!/^https:\/\/[\w.-]+(?:\/[\w.-]+)*\/?$/.test(base)) return ['Mirror check skipped. Invalid HTTPS base URL.'];
  const { channel, version, files } = manifest;
  if (!['stable', 'test'].includes(channel) || versionOf(manifest.tag) !== version) throw new Error('Invalid manifest');
  const root = `${base.replace(/\/$/, '')}/${channel === 'test' ? 'prerelease' : 'stable'}/${version}/`;
  const installers = files.filter(file => platforms.some(p => p.id === file.platform && file.name.endsWith(p.suffix)));
  if (!installers.length || installers.some(file => !/^[\w.-]+$/.test(file.name))) throw new Error('Invalid installers');
  const results = await Promise.all(installers.map(async file => {
    try {
      const response = await request(root + file.name, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (response.status !== 200) return [`${file.name} returned HTTP ${response.status}`];
      const digest = response.headers.get('x-mirror-sha256')?.trim().toLowerCase();
      if (Number(response.headers.get('content-length')) !== file.size || (digest !== undefined && digest !== file.sha256)) {
        return [`${file.name} has a different size or SHA-256`];
      }
      return [];
    } catch {
      return [`${file.name} could not be checked. Check internal DNS and connectivity.`];
    }
  }));
  return results.flat();
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error('Usage: node scripts/release/verify-mirror.ts path/to/latest.json');
  const manifest: Manifest = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const warnings = await checkMirror(manifest, process.env.OPENTV_MIRROR_URL);
  for (const warning of warnings) console.warn(warning);
  if (!warnings.length) console.log(`Verified mirror installers for ${manifest.tag}`);
}
