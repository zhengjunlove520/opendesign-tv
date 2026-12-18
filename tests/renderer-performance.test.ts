import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observeFrames } from '../web/src/tracking/renderer-performance.ts';

function fixture(types: string[], sample = 0, now = () => 0) {
  let allowed = true;
  let update = () => {};
  let dispatch = (_entries: unknown[]) => {};
  const subscriptions: unknown[] = [];
  const events: unknown[] = [];
  class Observer {
    static supportedEntryTypes = types;
    constructor(cb: (list: unknown) => void) {
      dispatch = entries => cb({ getEntries: () => entries });
    }
    observe(options: unknown) { subscriptions.push(options); }
    disconnect() { subscriptions.push('stop'); }
  }
  observeFrames(() => allowed, listener => { update = listener; },
    (event, facts) => events.push({ event, facts }), Observer as unknown as typeof PerformanceObserver, sample, now);
  return {
    subscriptions, events, emit: (entries: unknown[]) => dispatch(entries),
    consent(value: boolean) { allowed = value; update(); },
  };
}

test('samples LoAF once per minute, projects only the dominant allowlisted bundle and stops on opt-out', () => {
  const f = fixture(['long-animation-frame', 'longtask']);
  assert.deepEqual(f.subscriptions, [{ type: 'long-animation-frame' }]);
  const entry = {
    duration: 136.7, startTime: 123, blockingDuration: 77.1,
    scripts: [
      { duration: 11, sourceURL: 'file:///private.js' },
      { duration: 57, sourceURL: 'https://example.test/assets/canvas-core-DBfn4cKD.js?token=private', invoker: 'private' },
    ],
  };
  f.emit([entry, { ...entry, duration: 89 }]);
  f.emit([entry]);
  assert.deepEqual(f.events, [{ event: 'renderer_long_frame', facts: {
    kind: 'loaf', duration_ms: 137, blocking_ms: 77, bundle: 'canvas-core',
  } }]);
  f.emit([{ ...entry, startTime: 61000, scripts: [{ duration: 88, sourceURL: 'file:///Users/private/secret.js' }] }]);
  assert.equal(f.events.length, 2);
  assert.match(JSON.stringify(f.events[1]), /"bundle":"other"/);
  assert.doesNotMatch(JSON.stringify(f.events), /private|token|Users|DBfn/);
  f.consent(false);
  f.emit([{ ...entry, startTime: 123000 }]);
  assert.equal(f.events.length, 2);
  f.consent(true);
  assert.deepEqual(f.subscriptions, [{ type: 'long-animation-frame' }, 'stop', { type: 'long-animation-frame' }]);
});

test('no observer outside the sample or on unsupported engines, with a bounded longtask fallback', () => {
  assert.deepEqual(fixture(['longtask'], 0.05).subscriptions, []);
  assert.deepEqual(fixture([]).subscriptions, []);
  const f = fixture(['longtask']);
  f.emit([{ duration: 49, startTime: 0 }, { duration: Infinity, startTime: 1 }]);
  assert.equal(f.events.length, 0);
  f.emit([{ duration: 990000, startTime: 100, name: 'private' }]);
  assert.deepEqual(f.events, [{ event: 'renderer_long_frame', facts: { kind: 'longtask', duration_ms: 60000 } }]);
});

test('frames spanning a grant are ignored even when delivered after the observer starts', () => {
  let now = 100;
  const f = fixture(['longtask'], 0, () => now);
  f.emit([{ startTime: 80, duration: 200 }]);
  assert.deepEqual(f.events, []);
  f.consent(false);
  now = 90000;
  f.consent(true);
  f.emit([{ startTime: now - 1, duration: 200 }]);
  assert.deepEqual(f.events, []);
  f.emit([{ startTime: now + 1, duration: 51 }]);
  assert.equal(f.events.length, 1);
});

test('a browser rejecting its advertised entry type cannot interrupt tracking or later consent changes', () => {
  for (const failure of ['construct', 'observe']) {
    let sync = () => {};
    let attempts = 0;
    let disconnected = false;
    class Unsupported {
      static supportedEntryTypes = ['long-animation-frame'];
      constructor() {
        attempts++;
        if (failure === 'construct') throw new TypeError('unavailable');
      }
      observe() { throw new DOMException('not supported', 'NotSupportedError'); }
      disconnect() { disconnected = true; }
    }
    observeFrames(() => true, listener => { sync = listener; }, assert.fail,
      Unsupported as unknown as typeof PerformanceObserver, 0);
    sync();
    assert.equal(attempts, 1);
    assert.equal(disconnected, failure === 'observe');
  }
});
