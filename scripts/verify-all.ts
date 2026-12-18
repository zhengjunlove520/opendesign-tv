import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

function run(cmd: string, args: string[], label: string) {
  console.log(`\n▶ ${label}: ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: process.cwd() });
  if (res.status !== 0) {
    throw new Error(`${label} failed with exit code ${res.status ?? 1}`);
  }
}

function getNonIgnoredFiles(): string[] {
  const raw = execFileSync('git', ['ls-files', '-co', '-z', '--exclude-standard'], { encoding: 'utf8' });
  return raw.split('\0').filter(Boolean);
}

function scanTrackedSecrets(files: string[]) {
  console.log('\n▶ Secret-leak scan on git non-ignored files');
  const configured = process.env.ATLASCLOUD_API_KEY?.trim();
  const legacyDigest = '494e776f0fb88f2a6cf01e5901b9a048f2433427dbdb42331e871a4bb3a82f24';
  const prefix = 'apikey-';
  const length = prefix.length + 32;

  for (const file of files) {
    const content = readFileSync(file);
    if (configured && configured.length > 10 && content.includes(configured)) {
      throw new Error(`Secret leak detected in ${file}`);
    }
    // Hash fixed-size byte windows so embedded values and binary files are covered.
    let start = content.indexOf(prefix);
    while (start !== -1 && start + length <= content.length) {
      const candidate = content.subarray(start, start + length);
      if (createHash('sha256').update(candidate).digest('hex') === legacyDigest) {
        throw new Error(`Secret leak detected in ${file}`);
      }
      start = content.indexOf(prefix, start + 1);
    }
  }
  console.log(`Checked ${files.length} non-ignored files — 0 secret leaks.`);
}

function scanPersonalPaths(files: string[]) {
  console.log('\n▶ Personal-path (/Users/) hygiene scan');
  const textExts = ['.ts', '.tsx', '.js', '.mjs', '.json', '.md', '.css', '.html', '.yml', '.yaml'];
  const matches: string[] = [];

  for (const file of files) {
    if (!textExts.some((ext) => file.endsWith(ext))) continue;
    if (file === 'scripts/verify-all.ts') continue;
    let content: string;
    try {
      content = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (line.includes('/Users/') && !line.includes('/Users/you/')) {
        matches.push(`${file}:${idx + 1}: ${line.trim().slice(0, 120)}`);
      }
    });
  }

  if (matches.length > 0) {
    throw new Error(`Personal /Users/ paths detected:\n${matches.join('\n')}`);
  }
  console.log('Personal-path scan passed — 0 personal /Users/ paths.');
}

async function main() {
  run('npm', ['run', 'typecheck'], 'TypeScript typecheck (server + web)');
  run('./node_modules/.bin/tsc', ['-p', 'desktop/tsconfig.json', '--noEmit'], 'TypeScript typecheck (desktop)');
  run('npm', ['run', 'lint:ui'], 'Open Design UI compliance lint (diff-only)');
  run('npm', ['run', 'build'], 'Production web build');
  run('npm', ['test'], 'Root and agent tests including live provider and reference scenarios');
  run('npm', ['--prefix', 'desktop', 'run', 'test:updates'], 'Desktop update tests');
  run('npm', ['--prefix', 'desktop', 'run', 'test:tools'], 'Desktop packaging and lifecycle tests');
  run(process.execPath, ['--experimental-strip-types', '--test', 'desktop/scripts/startup.test.mjs'], 'Desktop startup tests');
  run('npm', ['run', 'test:e2e'], 'Headless Chrome E2E UI verification');

  const files = getNonIgnoredFiles();
  scanPersonalPaths(files);
  scanTrackedSecrets(files);
  console.log('\n✅ ALL OPENTV V2 RELEASE GATES PASSED.');
}

main().catch((err) => {
  console.error('\n❌ Verification failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
