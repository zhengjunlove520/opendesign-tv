import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

type Installer = { name: string; id: number; digest: string; created_at: string };

// Both the public installer check and the publication gate must see the same
// files, even if a maintainer replaces or renames assets on an existing release.
export function installerKey(assets: Installer[], before = Infinity) {
  const identities = ['mac-arm64.dmg', 'mac-x64.dmg', 'win-x64-setup.exe'].map(suffix => {
    const matches = assets?.filter(asset => asset.name.endsWith(suffix));
    const asset = matches?.[0];
    if (matches?.length !== 1 || !Number.isSafeInteger(asset.id) || asset.id < 1 ||
        !/^sha256:[a-f0-9]{64}$/.test(asset.digest) || !(Date.parse(asset.created_at) < before)) {
      throw new Error('Invalid or changed upgrade baseline installer: ' + suffix);
    }
    return [asset.name, asset.id, asset.digest];
  });
  return createHash('sha256').update(JSON.stringify(identities)).digest('hex');
}

if (import.meta.main) process.stdout.write(installerKey(JSON.parse(readFileSync('release.json', 'utf8')).assets));
