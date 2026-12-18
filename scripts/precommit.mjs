#!/usr/bin/env node
// Fast local checks on the staged change. Opt in with `git config core.hooksPath .githooks`,
// or run `node scripts/precommit.mjs` by hand. CI remains the source of truth.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const started = Date.now();
const failures = [];
const notes = [];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error && result.error.code !== 'ENOENT') throw result.error;
  return result;
}

function gitOutput(...args) {
  const result = run('git', args);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout;
}

const root = gitOutput('rev-parse', '--show-toplevel').trim();
process.chdir(root);
const list = (...args) => gitOutput('diff', '--cached', '--name-only', '--no-renames', '-z', ...args).split('\0').filter(Boolean);
// Every touched path, including deletions and both sides of a rename, decides which checks run.
const changed = list();
// Only paths that still have a staged blob can be read.
const staged = list('--diff-filter=ACMT');
if (!changed.length) {
  console.log('Nothing staged. Pre-commit quick check skipped.');
  process.exit(0);
}

// Conflict markers and whitespace errors on staged lines.
const check = run('git', ['-c', 'core.quotePath=false', 'diff', '--cached', '--check']);
if (check.status !== 0) failures.push(check.stdout.trim() || check.stderr.trim());

// Parse the staged blob, not the working tree copy.
for (const file of staged.filter(name => name.endsWith('.json') && !/(^|\/)tsconfig[^/]*\.json$/.test(name))) {
  const blob = gitOutput('show', `:${file}`);
  try {
    JSON.parse(blob);
  } catch (error) {
    failures.push(`${file}: invalid JSON (${error instanceof Error ? error.message : String(error)})`);
  }
}

const harnessPackage = join(root, 'node_modules/@opendesignai/harness/package.json');
if (existsSync(harnessPackage) && existsSync(join(root, '.harness/config.json'))) {
  const { bin } = JSON.parse(readFileSync(harnessPackage, 'utf8'));
  const cli = join(dirname(harnessPackage), typeof bin === 'string' ? bin : bin['od-harness']);
  const harness = (...args) => run(process.execPath, [cli, ...args]);
  // Lints changed JS/TS and applies the size and suppression ratchets against the merge base.
  const verify = harness('verify', '--quick');
  if (verify.status !== 0) failures.push(`od-harness verify --quick failed:\n${verify.stdout}${verify.stderr}`.trim());
  if (changed.some(name => /(^|\/)(AGENTS|CLAUDE|REVIEW)\.md$/.test(name))) {
    const docs = harness('agents', 'docs');
    if (docs.status !== 0) failures.push(`od-harness agents docs failed:\n${docs.stdout}${docs.stderr}`.trim());
  }
} else {
  notes.push('Harness not installed; run npm ci to lint changed code.');
}

const workflows = staged.filter(name => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(name));
for (const file of workflows) {
  // Feed the staged blob so a working-tree fix cannot hide a staged error.
  const lint = run('actionlint', ['-shellcheck=', '-pyflakes=', '-stdin-filename', file, '-'], { input: gitOutput('show', `:${file}`) });
  if (lint.error) {
    notes.push('actionlint is not on PATH; CI lints workflows.');
    break;
  }
  if (lint.status !== 0) failures.push(`actionlint failed:\n${lint.stdout}${lint.stderr}`.trim());
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
for (const note of notes) console.log(`note: ${note}`);
if (failures.length) {
  for (const failure of failures) console.error(failure);
  console.error(`Pre-commit quick check failed in ${seconds}s. Fix the findings, or bypass once with git commit --no-verify.`);
  process.exit(1);
}
console.log(`Pre-commit quick check passed in ${seconds}s (${changed.length} staged paths).`);
