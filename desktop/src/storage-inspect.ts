import { lstatSync } from 'node:fs';
import path from 'node:path';
import { receiptPath, verifiedWeights } from '../../scripts/local-h3/weights.mjs';
import models from '../../shared/local-models.json' with { type: 'json' };

// Keep the digest catalog out of the main startup graph. Only the default
// installation belongs to the desktop. Never follow user-configured roots.
function openSkydiveFiles() {
  const files = new Set(Object.values(models).flatMap(model => model.files.flatMap(file => {
    const name = model.folder + '/' + file.path;
    return [name, name + '.part'];
  })));
  const directories = new Set<string>();
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) directories.add(dir);
  }
  return { files, directories };
}

export const openSkydive = openSkydiveFiles();

export function completeH3(home: string, root: string, partial: boolean, hasMarker: boolean) {
  const install = path.join(home, '.opentv', 'local-h3');
  const receipt = lstatSync(receiptPath(install), { throwIfNoEntry: false });
  // New installs carry a fingerprint receipt. Never fall back to an old
  // completion marker if that receipt is stale or points to another disk.
  return receipt
    ? receipt.isFile() && receipt.nlink === 1 && !partial && verifiedWeights(install, root)
    : hasMarker;
}
