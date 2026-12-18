import assert from 'node:assert/strict';
import { waitForCondition, type startMockCollector } from './tracking-collector.ts';

type Events = Awaited<ReturnType<typeof startMockCollector>>['events'];

export async function nodeAttempts(events: Events, nodeType: string, count: number) {
  const finished = () => events.filter(e => e.event === 'generation_finished');
  await waitForCondition(() => finished().length >= count);
  const attempts = finished();
  const starts = events.filter(e => e.event === 'generation_started');
  assert.equal(starts.length, count);
  assert.equal(attempts.length, count);
  assert.ok(attempts.every(e => e.properties?.node_type === nodeType));
  const ids = starts.map(e => e.properties?.generation_id);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, count);
  assert.deepEqual(attempts.map(e => e.properties?.generation_id).sort(), ids.sort());
  return attempts;
}

export function assertNoModelGeneration(p: Record<string, unknown>) {
  assert.equal(p.task_id, p.generation_id);
  assert.equal(p.model, 'unknown');
  assert.equal(p.model_provider, 'unknown');
  assert.equal(p.model_unknown_reason, 'no_model_required');
  assert.equal(p.model_provider_unknown_reason, 'no_model_required');
  assert.equal(p.estimated_cost_usd, 0);
  assert.equal(p.http_status, 0);
  assert.equal(p.requeue_429_count, 0);
  assert.equal([1, 2, 3, 4, 5].reduce((sum, i) => sum + Number(p['t' + i + '_ms']), 0), p.duration_ms);
}

export function assertExportPairs(events: Events, count: number, workId: string) {
  const starts = events.filter(e => e.event === 'export_started');
  const ends = events.filter(e => e.event === 'export_finished');
  assert.equal(starts.length, count);
  assert.equal(ends.length, count);
  assert.equal(new Set(starts.map(e => e.properties?.export_id)).size, count);
  for (const start of starts) {
    const id = start.properties?.export_id;
    assert.ok(id);
    assert.equal(start.properties?.work_id, workId);
    const end = ends.find(e => e.properties?.export_id === id);
    assert.ok(end);
    assert.equal(start.properties?.caller, end.properties?.caller);
  }
}
