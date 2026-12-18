import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('the postmortem template covers impact, timeline, root cause and gated follow-ups', () => {
  const template = read('docs/postmortems/TEMPLATE.md');
  for (const heading of ['## 概况', '## 摘要', '## 影响', '## 时间线', '## 根因', '## 检测与响应', '## 防复发措施']) {
    assert.ok(template.includes('\n' + heading + '\n'), heading);
  }
  for (const field of ['版本与渠道', '受影响平台', '推送范围', '严重度', '发生时间', '发现时间', '恢复时间', '发布负责人']) {
    assert.match(template, new RegExp(`^\\| ${field} \\|`, 'm'), field);
  }
  assert.match(template, /门禁类型/);
});

test('the release runbook links the postmortem guide, whose relative links resolve', () => {
  const runbook = read('docs/releasing-desktop.md');
  assert.match(runbook, /\]\(postmortems\/README\.md\)/);
  assert.match(runbook, /\]\(postmortems\/TEMPLATE\.md\)/);
  assert.match(runbook, /^### 灰度观察和回滚红线$/m);
  for (const path of ['docs/postmortems/README.md', 'docs/postmortems/TEMPLATE.md']) {
    for (const [, target] of read(path).matchAll(/\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)) {
      assert.ok(existsSync(new URL(target, new URL('../' + path, import.meta.url))), `${path} → ${target}`);
    }
  }
});

test('the runbook documents generated release notes and the stable notes requirement', () => {
  const runbook = read('docs/releasing-desktop.md');
  assert.match(runbook, /scripts\/release\/draft-notes\.ts/);
  assert.match(runbook, /<!-- release-notes-draft -->/);
  assert.match(runbook, /必须包含有效的 `feishu-summary`/);
  assert.match(runbook, /推送范围.*审批人.*北京时间/);
});
