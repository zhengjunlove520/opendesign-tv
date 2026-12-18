import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { parse } from 'yaml';
import { versionEdits } from '../scripts/release/sync-versions.ts';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('desktop, npm, product and plugin manifests ship one release version', () => {
  const edits = versionEdits(fileURLToPath(new URL('../', import.meta.url)));
  assert.deepEqual([...edits.keys()], [], 'Run node scripts/release/sync-versions.ts and commit the updated versions');
});

test('a root and desktop npm bump propagates to all seven companion manifests without changing unrelated fields', t => {
  const dir = mkdtempSync(join(tmpdir(), 'opentv-versions-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const write = (path: string, source: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), source);
  };
  const files = ['packages/opentv/package.json', 'packages/opentv/package-lock.json', 'packages/opentv/open-design.json',
    '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json', '.codex-plugin/plugin.json', '.claude-plugin/marketplace.json'];
  for (const file of files) write(file, read(file));
  for (const version of ['9.8.7', '9.8.8']) {
    for (const prefix of ['', 'desktop/']) {
      write(prefix + 'package.json', JSON.stringify({ version }));
      write(prefix + 'package-lock.json', JSON.stringify({ version, packages: { '': { version } } }));
    }
    const edits = versionEdits(dir);
    assert.deepEqual([...edits.keys()].sort(), files.toSorted());
    for (const [file, source] of edits) {
      const original = JSON.parse(read(file));
      original.version = version;
      if (file.endsWith('package-lock.json')) original.packages[''].version = version;
      if (file.endsWith('marketplace.json')) original.plugins.find((p: { name: string }) => p.name === 'opentv').version = version;
      assert.deepEqual(JSON.parse(source), original);
      write(file, source);
    }
    assert.equal(versionEdits(dir).size, 0);
  }
  write('package.json', '{"version":"0.1.0"}');
  assert.throws(() => versionEdits(dir), /package.json and its lockfile/);
});

test('both release guides document the GitHub-hosted default for manual candidates', () => {
  const runner = parse(read('.github/workflows/desktop-candidate.yml')).on.workflow_dispatch.inputs.mac_arm64_runner;
  assert.ok(read('desktop/README.md').includes("Apple silicon builds default to GitHub-hosted `" + runner.default + "`"));
  assert.ok(read('docs/releasing-desktop.md').includes('`mac_arm64_runner` 默认使用 `' + runner.default + '`'));
  assert.equal(runner.default, 'macos-15');
  assert.ok(runner.options.includes(runner.default));
});

test('the bilingual upgrade instructions direct original Mac users to the DMG', () => {
  const notes = read('docs/release-notes/v0.1.1.md');
  assert.match(notes, /Mac users on 0\.1\.0.*manually.*DMG/);
  assert.match(notes, /Mac 0\.1\.0 用户.*手动.*DMG/);
});

test('CI checks isolated release guide and candidate edits without running the full suite', () => {
  const { jobs } = parse(read('.github/workflows/ci.yml'));
  assert.equal(jobs.scope.outputs.run_release, '${{ steps.scope.outputs.run_release }}');
  assert.equal(jobs.core.needs, 'scope');
  const steps = jobs.core.steps;
  const scope = jobs.scope.steps.find((step: { id?: string }) => step.id === 'scope');
  const detect = scope.run.match(/detect_scope\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(detect);
  for (const path of ['desktop/README.md', 'docs/releasing-desktop.md', 'docs/release-notes/v0.1.1.md',
    '.github/workflows/desktop-candidate.yml']) {
    const result = execFileSync('bash', ['-eu', '-c',
      detect + '\ndetect_scope "$1"\necho "$run_core $run_release $run_browser $run_desktop"', 'scope', path],
    { encoding: 'utf8' });
    assert.equal(result.trim(), 'false true false false', path);
  }
  assert.match(scope.run, /run_release=\$run_release.*GITHUB_OUTPUT/);
  const check = steps.find((step: { run?: string }) => step.run?.includes('tests/release-consistency.test.ts'));
  assert.equal(check.if, "needs.scope.outputs.run_core == 'false' && needs.scope.outputs.run_release == 'true'");
  const install = steps.find((step: { id?: string }) => step.id === 'install');
  assert.match(install.if, /needs.scope.outputs.run_release == 'true'/);
  assert.equal(install['continue-on-error'], undefined);
});

test('desktop PRs run the packaged Linux startup spec inside the required core check', () => {
  const { jobs } = parse(read('.github/workflows/ci.yml'));
  const scope = jobs.scope.steps.find((step: { id?: string }) => step.id === 'scope');
  const detect = scope.run.match(/detect_scope\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(detect);
  for (const path of ['desktop/electron-builder.yml', 'desktop/package-lock.json', 'desktop/src/main.ts',
    'package.json', 'package-lock.json', 'server/media/tools.ts', 'shared/types.ts', 'mcp/index.ts', 'cli/index.ts', 'cli/commands.ts', 'LICENSE', 'NOTICE',
    'web/src/main.tsx',
    'scripts/local-h3/weights.mjs', 'skills/example/index.ts', 'skills/action-choreography-director/SKILL.md',
    'examples/short-drama-neon-rain/final.mp4']) {
    const flags = execFileSync('bash', ['-eu', '-c',
      detect + '\ndetect_scope "$1"\necho "$run_core $run_desktop"', 'scope', path], { encoding: 'utf8' });
    assert.equal(flags.trim(), 'true true', path);
  }
  const smoke = jobs.core.steps.find((step: { run?: string }) => step.run?.includes('packaged.spec.mjs'));
  assert.ok(smoke);
  assert.equal(smoke.if, "github.event_name == 'pull_request' && needs.scope.outputs.run_desktop != 'false'");
  assert.ok(!smoke['continue-on-error']);
  assert.match(smoke.run, /electron-builder --dir --publish never[\s\S]+linux-unpacked[\s\S]+OPENTV_E2E_EXE=[\s\S]+test:e2e -- packaged\.spec\.mjs/);
  assert.doesNotMatch(JSON.stringify(smoke), /secrets\.|\|\| true/);
  assert.ok(jobs.checks.needs.includes('core'));
  assert.equal(jobs.checks.name, 'OpenTV checks');
  assert.match(jobs.checks.steps[0].run, /"\$CORE" == success/);
});

test('scope consumes raw Git paths for packaged skills and keeps unrelated docs fast', t => {
  const dir = mkdtempSync(join(tmpdir(), 'opentv-scope-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'core.quotePath', 'true');
  const commit = () => git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
    'commit', '--allow-empty', '-qm', 'fixture');
  commit();
  const scope = parse(read('.github/workflows/ci.yml')).jobs.scope.steps.find((step: { id?: string }) => step.id === 'scope');
  const output = join(dir, 'outputs');
  for (const [path, desktop] of [
    ['skills/example/references/\u955c\u5934.md', true],
    ['skills/example/with spaces\tand\nlines.md', true],
    ['docs/\u955c\u5934.md', false],
  ] as const) {
    const base = git('rev-parse', 'HEAD');
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), 'fixture');
    git('add', '--', path);
    commit();
    writeFileSync(output, '');
    // Simulate macOS system Bash without the newer mapfile builtin.
    execFileSync('bash', ['-c', 'enable -n mapfile 2>/dev/null || true\n' + scope.run], { cwd: dir, env: {
      PR_BASE_SHA: base, EVENT_NAME: 'pull_request', PR_BASE_REF: 'main',
      RUNNER_TEMP: dir, GITHUB_OUTPUT: output,
    } });
    const flags = readFileSync(output, 'utf8').split('\n');
    assert.ok(flags.includes('run_desktop=' + desktop), path);
    assert.ok(flags.includes('run_core=' + desktop), path);
  }
});
