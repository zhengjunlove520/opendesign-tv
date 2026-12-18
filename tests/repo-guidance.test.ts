import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const nested = ['desktop/AGENTS.md', 'server/AGENTS.md', 'web/AGENTS.md'];
const guidance = ['AGENTS.md', ...nested, 'REVIEW.md'];

test('root AGENTS.md names the current repository and links every scoped guide', () => {
  const agents = read('AGENTS.md');
  assert.match(agents, /nexu-io\/opentv\b/);
  assert.doesNotMatch(agents, /nexu-io\/opendesign-tv/);
  for (const file of [...nested, 'REVIEW.md']) {
    assert.ok(existsSync(join(root, file)), file);
    assert.ok(agents.includes(`(${file})`), `AGENTS.md links ${file}`);
  }
  for (const dir of ['', 'desktop/', 'server/', 'web/']) {
    assert.equal(read(dir + 'CLAUDE.md').trim(), '@AGENTS.md', `${dir}CLAUDE.md loads AGENTS.md`);
  }
});

test('npm scripts named in agent guidance exist', () => {
  const scripts = (dir: string) => Object.keys(JSON.parse(read(join(dir, 'package.json'))).scripts);
  const known = new Map([['.', scripts('.')], ['desktop', scripts('desktop')], ['packages/opentv', scripts('packages/opentv')]]);
  let checked = 0;
  for (const file of guidance) {
    for (const [, prefix, name] of read(file).matchAll(/npm (?:--prefix ([\w/.-]+) )?run ([\w:.-]+)/g)) {
      const dir = (prefix ?? '.').replace(/\/$/, '');
      assert.ok(known.get(dir)?.includes(name), `${file}: npm ${prefix ? `--prefix ${prefix} ` : ''}run ${name}`);
      checked++;
    }
  }
  assert.ok(checked >= 10, `expected the guides to name the verification commands, found ${checked}`);
});

test('relative links in agent guidance and REVIEW.md resolve', () => {
  for (const file of guidance) {
    for (const [, target] of read(file).matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/.test(target)) continue;
      assert.ok(existsSync(join(root, file, '..', target)), `${file} links missing ${target}`);
    }
  }
});

test('agent instruction references resolve with the harness checker', () => {
  const pkg = join(root, 'node_modules/@opendesignai/harness/package.json');
  assert.ok(existsSync(pkg), 'install dependencies before running this test');
  const { bin } = JSON.parse(readFileSync(pkg, 'utf8'));
  const cli = join(pkg, '..', typeof bin === 'string' ? bin : bin['od-harness']);
  for (const command of ['docs', 'size']) {
    const result = spawnSync(process.execPath, [cli, 'agents', command], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, `od-harness agents ${command}:\n${result.stdout}${result.stderr}`);
  }
});

type Step = { id?: string; name?: string; if?: string; run?: string; env?: Record<string, string>; 'continue-on-error'?: unknown };
const ci = () => parse(read('.github/workflows/ci.yml')) as {
  jobs: Record<string, { outputs?: Record<string, string>; steps: Step[] }>;
};

test('CI lints workflows with a pinned, checksum-verified actionlint gate', () => {
  const steps = ci().jobs.core.steps;
  const step = steps.find(item => item.id === 'actionlint');
  assert.ok(step?.run && step.env, 'ci.yml core job has an actionlint step');
  assert.equal(step.name, 'Lint GitHub workflows');
  assert.equal(step['continue-on-error'], true);
  assert.match(step.env.ACTIONLINT_VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(step.env.ACTIONLINT_SHA256, /^[0-9a-f]{64}$/);
  assert.match(step.run, /curl -sSfL --retry 3 /);
  assert.match(step.run, /sha256sum -c -/);
  assert.match(step.run, /"\$install_dir\/actionlint" -color/);
  assert.ok(existsSync(join(root, '.github/actionlint.yaml')));
  const gate = steps.find(item => item.name === 'Fail on gate errors');
  assert.equal(gate?.env?.ACTIONLINT, '${{ steps.actionlint.outcome }}');
  assert.match(gate?.run ?? '', /for gate in [^\r\n]*\bACTIONLINT\b/);
});

test('CI checks agent guide edits on docs-only pull requests', () => {
  const { jobs } = ci();
  assert.equal(jobs.scope.outputs?.run_guidance, '${{ steps.scope.outputs.run_guidance }}');
  const scope = jobs.scope.steps.find(step => step.id === 'scope');
  const detect = scope?.run?.match(/detect_scope\(\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(detect, 'detect_scope is defined');
  const plan = (file: string) => spawnSync('bash', ['-eu', '-c',
    detect + '\ndetect_scope "$1"\necho "$run_core $run_guidance"', 'scope', file], { encoding: 'utf8' }).stdout.trim();
  for (const file of ['AGENTS.md', 'CLAUDE.md', 'REVIEW.md', 'desktop/AGENTS.md', 'server/CLAUDE.md', 'web/AGENTS.md']) {
    assert.equal(plan(file), 'false true', file);
  }
  assert.equal(plan('docs/TRACKING.md'), 'false false');
  assert.equal(plan('README.md'), 'false false');
  assert.match(scope?.run ?? '', /"run_guidance=\$run_guidance"[^\r\n]*>> "\$GITHUB_OUTPUT"/);
  const steps = jobs.core.steps;
  const check = steps.find(step => step.run?.includes('tests/repo-guidance.test.ts'));
  assert.equal(check?.if, "needs.scope.outputs.run_core == 'false' && needs.scope.outputs.run_guidance == 'true'");
  const install = steps.find(step => step.id === 'install');
  assert.match(install?.if ?? '', /needs\.scope\.outputs\.run_guidance == 'true'/);
  // A failed install must fail the required check (#514).
  assert.equal(install?.['continue-on-error'], undefined);
  const cache = steps.find(step => step.id === 'npm_cache');
  assert.match(cache?.if ?? '', /needs\.scope\.outputs\.run_guidance == 'true'/);
});

test('desktop guide gives a test build command that can run', () => {
  const guide = read('desktop/AGENTS.md');
  assert.match(guide, /OPENTV_API_ENV=test[\s\S]{0,200}OPENTV_TEST_ENDPOINTS/);
  assert.match(guide, /README\.md#api-environment/);
});

test('server guide isolates every directory SkillStore writes', () => {
  const guide = read('server/AGENTS.md');
  for (const name of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'OPENTV_HOME', 'homeDir']) {
    assert.match(guide, new RegExp('`' + name + '`'), name);
  }
});

const SYSTEM_PATH = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
const PRECOMMIT = join(root, 'scripts/precommit.mjs');
const POSIX_ONLY = { skip: process.platform === 'win32' ? 'POSIX shell and PATH layout' : false };

// Build every child environment from scratch: nothing such as GIT_DIR, GIT_INDEX_FILE,
// GIT_WORK_TREE or the developer's ~/.gitconfig (signing, hooks, templates) leaks in.
function sandbox(t: { after: (fn: () => void) => void }, label: string) {
  const base = mkdtempSync(join(tmpdir(), label));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const repo = join(base, 'repo');
  const bin = join(base, 'bin');
  for (const dir of [home, repo, bin]) mkdirSync(dir);
  const gitconfig = join(home, '.gitconfig');
  writeFileSync(gitconfig, '');
  const env: Record<string, string> = {
    PATH: [bin, ...SYSTEM_PATH].join(delimiter),
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CEILING_DIRECTORIES: base,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
  };
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env });
    assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout;
  };
  const precommit = (extra: Record<string, string> = {}) =>
    spawnSync(process.execPath, [PRECOMMIT], { cwd: repo, encoding: 'utf8', env: { ...env, ...extra } });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  return { base, repo, bin, git, precommit };
}

test('pre-commit quick check blocks staged conflict markers and broken JSON only', POSIX_ONLY, t => {
  const { repo, git, precommit } = sandbox(t, 'opentv precommit 预提交 ');
  writeFileSync(join(repo, 'README.md'), '# test\n');
  git('add', '.');
  git('commit', '-qm', 'init');

  let result = precommit();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Nothing staged/);

  writeFileSync(join(repo, 'data.json'), '{"ok": true}\n');
  writeFileSync(join(repo, '中文 路径.md'), 'fine\n');
  git('add', '.');
  result = precommit();
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Pre-commit quick check passed/);

  writeFileSync(join(repo, 'data.json'), '{"ok": true,}\n');
  git('add', 'data.json');
  result = precommit();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /data\.json: invalid JSON/);

  // The index decides: fixing only the working tree must not hide the staged error.
  writeFileSync(join(repo, 'data.json'), '{"ok": true}\n');
  assert.equal(precommit().status, 1);
  git('add', 'data.json');
  assert.equal(precommit().status, 0);

  writeFileSync(join(repo, 'README.md'), '# test\n<<<<<<< HEAD\na\n=======\nb\n>>>>>>> branch\n');
  git('add', 'README.md');
  result = precommit();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /leftover conflict marker/);
});

test('pre-commit quick check lints the staged workflow blob, not the working tree', POSIX_ONLY, t => {
  const { base, repo, bin, git, precommit } = sandbox(t, 'opentv precommit 工作流 ');
  // A stand-in actionlint that fails when stdin carries the marker.
  writeFileSync(join(bin, 'actionlint'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$ACTIONLINT_LOG"\nif grep -q STAGED_BAD; then echo "$4: bad"; exit 1; fi\n');
  chmodSync(join(bin, 'actionlint'), 0o755);
  const log = join(base, 'actionlint.log');
  const workflow = join(repo, '.github/workflows/ci.yml');
  mkdirSync(join(repo, '.github/workflows'), { recursive: true });
  writeFileSync(workflow, 'name: STAGED_BAD\n');
  git('add', '.github');
  writeFileSync(workflow, 'name: fixed in the working tree only\n');
  let result = precommit({ ACTIONLINT_LOG: log });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /actionlint failed/);
  assert.match(readFileSync(log, 'utf8'), /-stdin-filename \.github\/workflows\/ci\.yml -/);
  git('add', '.github');
  result = precommit({ ACTIONLINT_LOG: log });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('pre-commit quick check runs the guide checker when a guide is deleted or renamed', POSIX_ONLY, t => {
  const { repo, git, precommit } = sandbox(t, 'opentv precommit 指南 ');
  symlinkSync(join(root, 'node_modules'), join(repo, 'node_modules'), 'dir');
  mkdirSync(join(repo, '.harness'));
  mkdirSync(join(repo, 'server'));
  const files: Record<string, string> = {
    '.gitignore': 'node_modules\n',
    '.harness/config.json': JSON.stringify({ verify: { base: 'HEAD', lint: true, size: true, ratchet: true, clones: false, unused: false } }),
    '.oxlintrc.json': '{}\n',
    'oxlint-suppressions.json': '{}\n',
    'AGENTS.md': '# Guide\n\nSee [server](server/AGENTS.md).\n',
    'server/AGENTS.md': '# Server\n',
  };
  for (const [file, text] of Object.entries(files)) writeFileSync(join(repo, file), text);
  git('add', '.');
  git('commit', '-qm', 'init');

  git('rm', '-q', 'server/AGENTS.md');
  let result = precommit();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /od-harness agents docs failed[\s\S]*server\/AGENTS\.md/);

  git('reset', '-q', '--hard');
  git('mv', 'server/AGENTS.md', 'server/NOTES.md');
  result = precommit();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /od-harness agents docs failed/);
});

test('guidance tests ignore a hostile inherited Git environment', POSIX_ONLY, t => {
  const { base, repo, git } = sandbox(t, 'opentv hostile git ');
  writeFileSync(join(repo, 'keep.txt'), 'sentinel\n');
  git('add', '.');
  git('commit', '-qm', 'sentinel');
  const index = join(repo, '.git/index');
  const before = readFileSync(index);
  // A developer home whose ~/.gitconfig signs every commit with a failing program.
  const hostileHome = join(base, 'hostile-home');
  mkdirSync(hostileHome);
  writeFileSync(join(hostileHome, '.gitconfig'), '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n');
  const variants: Record<string, string>[] = [
    { GIT_INDEX_FILE: index },
    { GIT_DIR: join(repo, '.git'), GIT_WORK_TREE: repo },
    { GIT_CONFIG_GLOBAL: join(hostileHome, '.gitconfig') },
    { GIT_CONFIG_SYSTEM: join(hostileHome, '.gitconfig') },
  ];
  for (const variant of variants) {
    const result = spawnSync(process.execPath, [
      '--experimental-strip-types', '--test', '--test-reporter=tap', '--test-name-pattern=^pre-commit quick check',
      join(root, 'tests/repo-guidance.test.ts'),
    ], { cwd: root, encoding: 'utf8', env: { PATH: SYSTEM_PATH.join(delimiter), HOME: hostileHome, ...variant } });
    const label = Object.keys(variant).join('+');
    assert.equal(result.status, 0, `${label}\n${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^# pass 3$/m, label);
    assert.deepEqual(readFileSync(index), before, `${label} left the outer index untouched`);
    assert.equal(git('status', '--porcelain'), '', label);
  }
});
