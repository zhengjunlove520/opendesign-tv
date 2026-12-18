import { BRAND } from '../../shared/brand.ts';
import { installedTests } from './installed-tests.mjs';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('../', import.meta.url));
const home = await mkdtemp(join(tmpdir(), 'opentv smoke-'));
const exe = join(home, BRAND.displayName, BRAND.internal.linuxExecutableName);
const media = process.argv.includes('--missing') ? 'missing' : process.argv.includes('--media') ? 'override' : 'bundled';
try {
  await cp(join(desktop, 'release/linux-unpacked'), dirname(exe), { recursive: true });
  if (media === 'missing') await rm(join(dirname(exe), 'resources/app-server/media'), { recursive: true });
  if (media === 'override') {
    for (const key of ['FFMPEG_PATH', 'FFPROBE_PATH']) {
      if (!isAbsolute(process.env[key] ?? '')) throw new Error('Expected absolute ' + key);
      execFileSync(process.env[key], ['-version']);
    }
  }
  execFileSync(process.execPath, installedTests(), {
    cwd: desktop, stdio: 'inherit',
    env: { ...process.env, OPENTV_E2E_EXE: exe, OPENTV_E2E_MEDIA: media,
      OPENTV_E2E_NO_SANDBOX: process.argv.includes('--no-sandbox') ? '1' : '0' },
  });
} finally {
  await rm(home, { recursive: true, force: true });
}
