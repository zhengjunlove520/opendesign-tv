import { parse } from 'yaml';
import { channelObjects } from './channel.ts';
import type { Manifest } from './manifest.ts';

// Frozen contract from 0.1.1. Keep testing the actual assembled YAML against
// the installed updater even after the next client relaxes its filename rules.
export function checkInstalledClients(manifest: Manifest, files: string, brandPrefix?: string) {
  const { version } = manifest;
  const prefix = version + '/OpenDesign-TV-' + version + '-';
  for (const feed of channelObjects(manifest, files, undefined, brandPrefix).feeds) {
    const info = parse(feed.body, { maxAliasCount: 0 });
    const required = feed.name === 'latest.yml' ? ['win-x64-setup.exe'] : ['mac-arm64.zip', 'mac-x64.zip'];
    const allowed = feed.name === 'latest.yml' ? required : [...required, 'mac-arm64.dmg', 'mac-x64.dmg'];
    const entries = info.files as Array<{ url: string; sha512: string; isAdminRightsRequired?: boolean }>;
    if (version.length > 64 || !required.every(name => entries.some(file => file.url === prefix + name)) ||
        !entries.every(file => allowed.some(name => file.url === prefix + name) &&
          /^[A-Za-z0-9+/]{86}==$/.test(file.sha512) && !file.isAdminRightsRequired)) {
      throw new Error('Installed desktop updater cannot consume ' + feed.name);
    }
  }
}
