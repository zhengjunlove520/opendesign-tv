import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProviderService } from '../server/providers/store.ts';
import { generateCompatibleSpeech, listCompatibleModels } from '../server/providers/compatible.ts';
import { qwenSpeech } from '../server/providers/qwen-speech.ts';
import { speechVoiceState } from '../shared/speech-voices.ts';

const baseUrl = 'https://maas.qianwenaiapi.com/compatible-mode/v1';
const ids = ['qwen3-tts-flash', 'qwen3-tts-flash-realtime', 'qwen-audio-3.0-asr-flash', 'qwen3.8-omni-flash-realtime', 'MiniMax/speech-2.8-hd'];

test('a custom Qwen provider resolves audio and generates with its own key through the standard workflow service', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-qwen-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const service = new ProviderService(path.join(root, 'config.json'));
  await service.upsertProvider({ id: 'opendesign-account', enabled: false });
  await service.upsertProvider({ id: 'qwen-test', kind: 'openai-compatible', baseUrl, apiKey: 'mock-only', enabled: true });
  const requests: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json({ data: ids.map(id => ({ id })) });
    requests.push(String(url));
    if (init?.method === 'POST') {
      assert.equal(new Headers(init.headers).get('authorization'), 'Bearer mock-only');
      assert.equal(JSON.parse(String(init.body)).input.voice, 'Cherry');
      return Response.json({ output: { audio: { url: 'https://audio.example.org/result.wav' } } });
    }
    return new Response(Buffer.from('RIFFmock-WAVE'), { headers: { 'Content-Type': 'audio/wav' } });
  });
  const result = await service.generateAudio({ model: ids[0], providerId: 'qwen-test', prompt: '测试配音', mode: 'text-to-speech' });
  assert.equal(result.providerId, 'qwen-test');
  assert.equal(result.voiceId, 'Cherry');
  assert.equal(result.outputs[0].mimeType, 'audio/wav');
  assert.deepEqual(requests, ['https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation', 'https://audio.example.org/result.wav']);
});

test('Qwen catalog enables only the supported HTTP synthesis model and supplies a valid default voice', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: ids.map(id => ({ id })) }));
  const models = await listCompatibleModels({ providerId: 'qwen-test', baseUrl, preview: true });
  assert.equal(models.length, ids.length);
  assert.deepEqual(models.filter(m => m.available !== false).map(m => m.id), ['qwen3-tts-flash']);
  const model = models[0];
  assert.deepEqual(model.supportedModes, ['text-to-speech']);
  assert.equal(model.capabilities?.defaultVoice, 'Cherry');
  assert.equal(speechVoiceState(model, {}).blocked, false);
  assert.equal(speechVoiceState(model, { voiceId: 'alloy' }).blocked, true);
  for (const host of ['https://example.org/compatible-mode/v1', 'https://maas.qianwenaiapi.com.example.org/compatible-mode/v1', 'http://maas.qianwenaiapi.com/compatible-mode/v1']) {
    assert.equal(qwenSpeech(host, model.id), undefined);
  }
});

test('Qwen uses native JSON synthesis followed by an unauthenticated audio download', async t => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const wav = Buffer.from('RIFFmock-WAVE');
  t.mock.method(globalThis, 'fetch', async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/models')) return Response.json({ data: [{ id: ids[0] }] });
    if (String(url).endsWith('/generation')) return Response.json({ output: { finish_reason: 'stop', audio: { url: 'https://audio.example.org/result.wav' } } });
    return new Response(wav, { headers: { 'Content-Type': 'audio/wav' } });
  });
  const [model] = await listCompatibleModels({ providerId: 'qwen-test', baseUrl, preview: true });
  calls.length = 0;
  const audio = await generateCompatibleSpeech({ baseUrl, apiKey: 'test-secret', model, input: '测试配音' });
  assert.equal(calls[0].url, 'https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation');
  assert.deepEqual(JSON.parse(calls[0].init!.body as string), { model: ids[0], input: { text: '测试配音', voice: 'Cherry' } });
  assert.equal(new Headers(calls[0].init!.headers).get('authorization'), 'Bearer test-secret');
  assert.equal(new Headers(calls[1].init!.headers).get('authorization'), null);
  assert.equal(audio.mimeType, 'audio/wav');
  assert.deepEqual(audio.buffer, wav);
  calls.length = 0;
  await assert.rejects(generateCompatibleSpeech({ baseUrl, model, input: 'Hello', voice: 'alloy' }), /音色/);
  assert.equal(calls.length, 0);
  t.mock.method(globalThis, 'fetch', async () => new Response('private error', { status: 403 }));
  await assert.rejects(generateCompatibleSpeech({ baseUrl, model, input: 'Hello' }), error =>
    error instanceof Error && /403/.test(error.message) && !/private/.test(error.message));
});

test('Qwen does not retry failed synthesis or accept an incomplete response as audio', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: ids[0] }] }));
  const [model] = await listCompatibleModels({ providerId: 'qwen-test', baseUrl, preview: true });
  let posts = 0;
  for (const response of [{ code: 'InvalidParameter' }, { output: {} }, { output: { audio: { url: 'file:///secret.wav' } } }]) {
    t.mock.method(globalThis, 'fetch', async () => { posts++; return Response.json(response); });
    await assert.rejects(generateCompatibleSpeech({ baseUrl, model, input: 'Hello' }), /千问/);
  }
  assert.equal(posts, 3);
});
