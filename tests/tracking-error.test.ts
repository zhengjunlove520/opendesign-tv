import assert from 'node:assert/strict';
import { it } from 'node:test';
import { classifyTrackingError } from '../shared/tracking-config.ts';

it('separates HTTP 5xx and gateway failures from local runtime errors', () => {
  for (let status = 500; status < 600; status++) {
    assert.equal(classifyTrackingError({ status }), 'server_error');
    assert.equal(classifyTrackingError({ statusCode: status }), 'server_error');
  }
  assert.equal(classifyTrackingError({ code: 'rate_limited', linkStatus: 503 }), 'server_error');
  assert.equal(classifyTrackingError(Object.assign(new Error('timeout'), { status: 504 })), 'server_error');
  for (const message of [
    'status 502', 'Request failed with status code 503', 'HTTP 500', 'fal result fetch HTTP 503',
    'HTTP/1.1 502', 'HTTP 503: request id 14290',
    'Failed to fetch reference image (502)', 'WaveSpeed submit error (500): failed',
    'Internal Server Error', 'Bad Gateway', 'Service Unavailable', 'Gateway Timeout', '504 Gateway Time-out',
  ]) {
    assert.equal(classifyTrackingError(message), 'server_error', message);
    assert.equal(classifyTrackingError(new Error(message)), 'server_error', message);
  }
});

it('uses explicit provider statuses before gateway wording and unrelated numbers', () => {
  for (const [message, category] of [
    ['HTTP 401: Service Unavailable', 'auth_expired'],
    ['HTTP 402: Internal Server Error', 'insufficient_balance'],
    ['HTTP 403: Bad Gateway', 'auth'],
    ['status 429: Service Unavailable', 'rate_limit'],
    ['HTTP 429: Gateway Timeout', 'rate_limit'],
    ['HTTP 404: Bad Gateway', 'runtime'],
    ['HTTP 401: request id 402', 'auth_expired'],
    ['HTTP 503: request id 429', 'server_error'],
    ['status code 502: request id 401', 'server_error'],
    ['HTTP/1.1 429: upstream status 503', 'rate_limit'],
    ['AtlasCloud error (500): prediction failed', 'server_error'],
    ['AtlasCloud error (503): request id 429', 'server_error'],
    ['AtlasCloud error (429): Bad Gateway', 'rate_limit'],
    ['AtlasCloud error (500): upstream status 429', 'server_error'],
    ['Bad Gateway: request id 429', 'server_error'],
  ]) {
    assert.equal(classifyTrackingError(message), category, message);
    assert.equal(classifyTrackingError(new Error(message)), category, message);
  }
});

it('preserves rate limits and non-HTTP failures, including unrelated numbers', () => {
  assert.equal(classifyTrackingError(Object.assign(new Error('Bad Gateway'), { status: 429 })), 'rate_limit');
  assert.equal(classifyTrackingError({ statusCode: 429 }), 'rate_limit');
  assert.equal(classifyTrackingError({ code: 'rate_limited', linkStatus: 429 }), 'rate_limit');
  assert.equal(classifyTrackingError('HTTP 429: Service Unavailable'), 'rate_limit');
  assert.equal(classifyTrackingError('request timed out'), 'timeout');
  assert.equal(classifyTrackingError('fetch failed'), 'network');
  for (const error of [
    new Error('unexpected failure'), '500 items', 'status 5000', { status: 499 }, { status: 500.5 }, { statusCode: 600 },
  ]) {
    assert.equal(classifyTrackingError(error), 'runtime');
  }
});

it('ranks transport and account failures above policy wording in text and plain errors', () => {
  for (const [failure, category] of [
    ['HTTP 503', 'server_error'], ['HTTP 429', 'rate_limit'], ['HTTP 401', 'auth_expired'],
    ['HTTP 402', 'insufficient_balance'], ['timed out', 'timeout'], ['cancelled', 'cancelled'],
  ]) {
    for (const signal of ['moderation', 'content_policy', 'safety_filter', 'input_policy']) {
      const message = failure + ': ' + signal;
      assert.equal(classifyTrackingError(message), category, message);
      assert.equal(classifyTrackingError(new Error(message)), category, message);
    }
  }
  for (const message of ['HTTP 403: input_policy', 'validation: input_policy']) {
    assert.equal(classifyTrackingError(message), 'input_policy_rejected');
    assert.equal(classifyTrackingError(new Error(message)), 'input_policy_rejected');
  }
});
