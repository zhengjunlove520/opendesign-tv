import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { buildCard } from '../scripts/release/feishu-release-card.ts';
import { recordSyncAction, releaseFacts, syncActionTime, withReleaseFacts } from '../scripts/release/feishu-release-facts.ts';
import { inspectRelease } from '../scripts/release/manifest.ts';

const snapshot = readFileSync(new URL('./fixtures/release-v0.1.1.json', import.meta.url), 'utf8');
const published = JSON.parse(snapshot);
const manifest = inspectRelease(published);

test('release facts show rollout scope, approver and Beijing time', () => {
  const at = '2026-12-16T01:48:02Z';
  assert.equal(releaseFacts({ actor: 'heggria', at }), '推送范围：全量\n审批人：heggria · 2026-12-16 09:48 北京时间');
  assert.equal(releaseFacts({ rollout: 100, actor: 'heggria', at }).split('\n')[0], '推送范围：全量');
  assert.equal(releaseFacts({ rollout: 20, actor: 'heggria', at }).split('\n')[0], '推送范围：灰度 20%');
  assert.equal(releaseFacts({ rollout: { mac: 100, windows: 100 }, at }).split('\n')[0], '推送范围：全量');
  assert.equal(releaseFacts({ rollout: { mac: 20, windows: 0 }, at }).split('\n')[0], '推送范围：macOS 20% · Windows 0%');
  // A rollback restores pointers, so the rollout line would be misleading.
  assert.equal(releaseFacts({ rollback: true, actor: 'release-bot', at }), '审批人：release-bot · 2026-12-16 09:48 北京时间');
  // Midnight UTC on New Year's Eve is already the next day and year in Beijing.
  assert.match(releaseFacts({ actor: 'a', at: '2026-12-31T16:05:00Z' }), /2027-01-01 00:05 北京时间/);
});

test('release facts drop untrusted actors and invalid times instead of rendering them', () => {
  for (const actor of ['', 'a b', '<at id=all></at>', '[x](https://example.org)', '-lead', 'x'.repeat(40), 'name\n推送范围：全量']) {
    assert.doesNotMatch(releaseFacts({ actor, at: '2026-12-16T01:48:02Z' }), /审批人：[^·]*[<[\n]/);
    assert.equal(releaseFacts({ actor, at: '2026-12-16T01:48:02Z' }), '推送范围：全量\n审批时间：2026-12-16 09:48 北京时间');
  }
  assert.equal(releaseFacts({ actor: 'heggria', at: 'not a date' }), '推送范围：全量\n审批人：heggria');
  assert.equal(releaseFacts({ actor: 'dependabot[bot]' }), '推送范围：全量\n审批人：dependabot[bot]');
});

test('cards gain a facts block after the highlights only when the workflow supplies them', () => {
  const card = buildCard(manifest, true, published.body);
  assert.deepEqual(withReleaseFacts(card, {}), card);
  assert.deepEqual(withReleaseFacts(card, { at: manifest.publishedAt }), card);
  const enriched = withReleaseFacts(card, { rollout: 20, actor: 'heggria', at: manifest.publishedAt });
  const elements = enriched.card.body.elements;
  assert.equal(elements.length, card.card.body.elements.length + 1);
  assert.deepEqual(elements[0], card.card.body.elements[0]);
  assert.deepEqual(elements[1], {
    tag: 'markdown', text_size: 'notation',
    content: releaseFacts({ rollout: 20, actor: 'heggria', at: manifest.publishedAt }),
  });
  assert.deepEqual(elements.slice(2), card.card.body.elements.slice(1));
  // The input card is not mutated, so previews and deliveries cannot drift.
  assert.equal(card.card.body.elements.length, elements.length - 1);
});

function runCard(env: Record<string, string>, files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'opentv-facts-'));
  try {
    const dir = join(root, 'opentv-release');
    mkdirSync(dir);
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
    writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest));
    writeFileSync(join(dir, 'github.json'), snapshot);
    const result = spawnSync(process.execPath, ['scripts/release/sync.ts', 'card'], {
      encoding: 'utf8', env: { RUNNER_TEMP: root, SYNCED: 'true', ...env },
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(join(dir, 'card.json'), 'utf8'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const synced = { 'synced-at': '2026-12-17T03:00:59.000Z\n' };

test('sync cards include the triggering actor, rollout and the time this run synced', () => {
  const env = { DRY_RUN: 'false', POINTERS_UPDATED: 'true', RELEASE_ACTOR: 'heggria', MAC_PERCENTAGE: '30', WINDOWS_PERCENTAGE: '0' };
  const card = runCard(env, synced);
  assert.deepEqual(card, withReleaseFacts(buildCard(manifest, true, published.body), {
    rollout: { mac: 30, windows: 0 }, actor: 'heggria', at: '2026-12-17T03:00:59.000Z',
  }));
  assert.match(JSON.stringify(card), /推送范围：macOS 30% · Windows 0%\\n审批人：heggria · 2026-12-17 11:00 北京时间/);
  // The preview and the delivered card read the same record, so both show the sync time, not "now".
  assert.deepEqual(runCard(env, synced), card);
});

test('retries and backfills never pair the current actor with the original publication time', () => {
  // The v0.1.1 fixture was published long before this run. Without a sync record there is no time to claim.
  const retry = JSON.stringify(runCard({ DRY_RUN: 'false', POINTERS_UPDATED: 'true', RELEASE_ACTOR: 'someone-else' }));
  assert.match(retry, /审批人：someone-else"/);
  assert.doesNotMatch(retry, /北京时间/);
  assert.equal(manifest.publishedAt.slice(0, 4), '2026');
  // Dry-run previews name the previewer but make no approval-time claim either.
  assert.doesNotMatch(JSON.stringify(runCard({ RELEASE_ACTOR: 'heggria', LATEST_RELEASE: 'true' })), /北京时间/);
});

test('cards claim a rollout only for pointer changes, or for planned changes in dry runs', () => {
  const at = '2026-12-16T01:48:02Z';
  assert.equal(releaseFacts({ pointersChanged: false, actor: 'heggria', at }), '审批人：heggria · 2026-12-16 09:48 北京时间');
  assert.equal(releaseFacts({ pointersChanged: false, rollout: 20, at }), '审批时间：2026-12-16 09:48 北京时间');
  for (const env of [
    // A historical backfill uploads files but keeps the active release.
    { DRY_RUN: 'false', POINTERS_UPDATED: 'false' } as Record<string, string>,
    { DRY_RUN: 'false', POINTERS_UPDATED: 'false', STAGING_PERCENTAGE: '20' },
    // Real syncs whose upload was skipped or failed before the pointers changed.
    { DRY_RUN: 'false', LATEST_RELEASE: 'true' },
    { DRY_RUN: 'false', LATEST_RELEASE: 'true', STAGING_PERCENTAGE: '20' },
    // Dry runs follow the prepare step's latest-release check.
    { LATEST_RELEASE: 'false' },
  ]) {
    const card = JSON.stringify(runCard({ RELEASE_ACTOR: 'heggria', ...env }, synced));
    assert.doesNotMatch(card, /推送范围/, JSON.stringify(env));
    assert.match(card, /审批人：heggria/);
  }
  assert.match(JSON.stringify(runCard({ RELEASE_ACTOR: 'heggria', DRY_RUN: 'false', POINTERS_UPDATED: 'true' })), /推送范围：全量/);
  assert.match(JSON.stringify(runCard({ RELEASE_ACTOR: 'heggria', LATEST_RELEASE: 'true', STAGING_PERCENTAGE: '20' })), /推送范围：灰度 20%/);
});

test('sync actions record their time once, right after R2 or the pointers change', t => {
  const dir = mkdtempSync(join(tmpdir(), 'opentv-acted-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(syncActionTime(dir), undefined);
  recordSyncAction(dir, new Date('2026-12-17T03:00:59Z'));
  assert.equal(syncActionTime(dir), '2026-12-17T03:00:59.000Z');
  const sync = readFileSync(new URL('../scripts/release/sync.ts', import.meta.url), 'utf8');
  assert.match(sync, /if \(target\) \{\n\s+recordSyncAction\(dir\);/);
  assert.match(sync, /await publish\([^;]+pendingPromotion\(manifest, release\.id, repo\)\);\n\s+recordSyncAction\(dir\);/);
});

test('release sync passes the triggering actor and pointer outcome to card previews and Feishu delivery', () => {
  const workflow = parse(readFileSync(new URL('../.github/workflows/release-sync.yml', import.meta.url), 'utf8'));
  const steps: { name?: string; env?: Record<string, string> }[] = workflow.jobs.sync.steps;
  for (const name of ['Preview unsigned Feishu card', 'Notify Feishu if configured']) {
    const step = steps.find(s => s.name === name);
    assert.equal(step?.env?.RELEASE_ACTOR, '${{ github.triggering_actor }}', name);
    assert.equal(step?.env?.POINTERS_UPDATED, '${{ steps.upload.outputs.pointers_updated }}', name);
    assert.equal(step?.env?.LATEST_RELEASE, '${{ steps.prepare.outputs.latest_release }}', name);
  }
});
