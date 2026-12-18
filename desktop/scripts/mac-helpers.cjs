const { copyFile, mkdir } = require('node:fs/promises');
const { join } = require('node:path');
const { parsePlistFile, savePlistFile } = require('app-builder-lib/out/util/plist.js');
const { CURRENT_MAC_HELPER, LEGACY_MAC_HELPERS } = require('../../shared/brand.ts');

// A saved Agent command may run before the first launch repairs it. Only
// compatibility copies get a .legacy ID. Electron needs the original intact.
module.exports = async function addLegacyMacHelper(app, productName) {
  const name = productName + ' Helper';
  if (name !== CURRENT_MAC_HELPER) throw new Error('Unexpected macOS Helper: ' + name);
  const frameworks = join(app, 'Contents', 'Frameworks');
  const source = join(frameworks, name + '.app', 'Contents');
  const info = await parsePlistFile(join(source, 'Info.plist'));
  for (const helper of LEGACY_MAC_HELPERS) {
    const legacy = join(frameworks, helper + '.app', 'Contents');
    if (source.toLowerCase() === legacy.toLowerCase()) throw new Error('Cannot overwrite the primary macOS Helper');
    await mkdir(join(legacy, 'MacOS'), { recursive: true });
    await copyFile(join(source, 'MacOS', name), join(legacy, 'MacOS', helper));
    await savePlistFile(join(legacy, 'Info.plist'), {
      ...info,
      CFBundleIdentifier: info.CFBundleIdentifier + '.legacy',
      CFBundleExecutable: helper,
    });
  }
};
