import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const driverStep = 'Verify upgrade driver for hardened Electron';
export const driverError = 'Desktop upgrade requires the Chromium CDP driver from #485. Hardened clients disable the Node Inspector. Restore the driver and rerun Desktop install check.';

// The release job installs production dependencies only. Check the entry point
// without executing it (it installs and removes apps on a disposable account).
export function requireUpgradeDriver() {
  const dir = join('desktop', 'e2e');
  try {
    const entry = readFileSync(join(dir, 'upgrade.mjs'), 'utf8');
    const launcher = readFileSync(join(dir, 'launch.mjs'), 'utf8');
    const driver = readFileSync(join(dir, 'upgrade-driver.mjs'), 'utf8');
    if (!entry.includes('./upgrade-driver.mjs') || !entry.includes('feed.args') ||
        !/await\s+launchPackaged\s*\(/.test(entry) || !launcher.includes('connectOverCDP') ||
        /_electron|app\.evaluate|firstWindow|--inspect/.test([entry, launcher, driver].join('\n'))) {
      throw new Error('Expected a CDP launch with the pinned upgrade feed');
    }
  } catch (cause) {
    throw new Error(driverError, { cause });
  }
}

// On both install runners also load the actual modules with their dependencies.
if (import.meta.main) {
  requireUpgradeDriver();
  try {
    const load = (file: string) => import(pathToFileURL(join('desktop', 'e2e', file)).href);
    const driver = await load('upgrade-driver.mjs');
    const launcher = await load('launch.mjs');
    if ([driver.stageUpdate, driver.waitForUpgradeExit, launcher.launchPackaged].some(fn => typeof fn !== 'function')) {
      throw new Error('Incomplete installed-client driver');
    }
  } catch (cause) {
    throw new Error(driverError, { cause });
  }
}
