import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BRAND } from '../../shared/brand.ts';

export async function stageMacLocalizations() {
  for (const locale of ['en', 'zh_CN', 'ja', 'ko']) {
    const name = locale + '.lproj';
    const source = join(import.meta.dirname, '../build/localizations', name, 'InfoPlist.strings');
    const dest = join(import.meta.dirname, '../.stage/localizations', name);
    const text = (await readFile(source, 'utf8')).replaceAll('{displayName}', () => BRAND.displayName);
    await mkdir(dest, { recursive: true });
    await writeFile(join(dest, 'InfoPlist.strings'), text);
  }
}
