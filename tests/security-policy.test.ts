import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { parse } from 'yaml';

const root = new URL('../', import.meta.url);

test('SECURITY.md reports privately to this repository with soft response targets', async () => {
  const policy = await readFile(new URL('SECURITY.md', root), 'utf8');
  assert.match(policy, /\(https:\/\/github\.com\/nexu-io\/opentv\/security\/advisories\/new\)/);
  assert.doesNotMatch(policy, /opendesign-tv/);
  // Only the latest stable release is supported until maintainers decide otherwise.
  const supported = policy.split('\n').filter(line => /^\|.*\|\s*Yes\b/.test(line));
  assert.deepEqual(supported.map(line => line.split('|')[1].trim()), ['Latest stable release']);
  // Response times are goals, not commitments, until the owner confirms them.
  const process = policy.slice(policy.indexOf('## Response process'));
  assert.ok(process.length > 20, 'missing response process');
  for (const item of process.split(/\n(?=\d+\. )/).filter(item => /\b\d+ (business )?days?\b/.test(item))) {
    assert.match(item, /\bwe aim to\b/i, item);
  }
});

test('the private vulnerability report form requires summary, reproduction and impact', async () => {
  const form = parse(await readFile(new URL('.github/VULNERABILITY_REPORT.yml', root), 'utf8'));
  assert.equal(typeof form.name, 'string');
  const fields = new Map(form.body.map((field: { id: string }) => [field.id, field]));
  for (const id of ['summary', 'proof_of_concept', 'impact']) {
    const field = fields.get(id) as { type: string; validations?: { required?: boolean } } | undefined;
    assert.equal(field?.type, 'textarea', id);
    assert.equal(field?.validations?.required, true, id);
  }
  for (const field of form.body) assert.ok(['checkboxes', 'dropdown', 'input', 'markdown', 'textarea'].includes(field.type));
});
