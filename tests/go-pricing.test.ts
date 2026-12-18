import assert from 'node:assert/strict';
import { test } from 'node:test';
import { goPricing, goPricingWithMeta, resetGoPricingCache } from '../server/go-pricing.ts';
import { PRISM_COROUTER_MODELS_RESOURCE_ID } from '../shared/prism-pricing.ts';

function prismLocaleEnvelope(models: unknown[], version = '1.1.0-test') {
  return {
    localeVersion: 'v1',
    resourceId: PRISM_COROUTER_MODELS_RESOURCE_ID,
    environment: 'prod',
    channel: 'default',
    publicationId: '50765685-f48c-4b4a-8364-21ee34a86e7f',
    generation: 1,
    versionId: 'ver_a201c064c4eabb660583742cabc1b829',
    versionRevision: 1,
    version,
    schemaId: '072a3873-7275-46f5-8627-5d96de3b800a',
    schemaVersion: 2,
    defaultLocale: 'en',
    locale: 'en',
    content: { models },
  };
}

const sampleModels = [
  { slug: 'seedance-2-5', name: 'Seedance 2.5', type: 'video', provider: 'ByteDance', icon: '/agents/bytedance.svg', priceSummary: '$6.4–$11.7/1M vid tok' },
  { slug: 'elevenlabs-v3', name: 'ElevenLabs V3', type: 'audio', provider: 'ElevenLabs', icon: 'https://r.open-design.ai/files/el.png', priceSummary: '$0.1 / 1K chars' },
  {
    slug: 'nano-banana-3',
    name: 'Nano Banana 3',
    type: 'image',
    provider: 'Google',
    icon: 'https://r.open-design.ai/files/nb3.png',
    priceSummary: '$0.0336–$0.3402/img',
    minRate: 0.0336,
    imageGenRows: [
      { key: '1K', label: '1K resolution (default)', rate: 0.0336 },
      { key: '2K', label: '2K resolution', rate: 0.0504 },
    ],
  },
  { slug: 'tripo-3-0', name: 'Tripo 3.0', type: '3d', provider: 'Tripo', icon: '/model-icons/tripo.svg', priceSummary: '$0.3 / gen' },
  { slug: 'gpt-6-3-astra', name: 'GPT-6.3 Astra', type: 'llm', provider: 'OpenAI', icon: '/agents/openai.svg', input: 8, output: 40 },
];

test('Prism corouterModels catalog backs off with empty or stale rows and recovers after a minute', async (t) => {
  resetGoPricingCache();
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);

  let mode: 'offline' | 'valid' | 'invalid' | 'recovered' = 'offline';
  let requestCount = 0;
  const requestedUrls: string[] = [];

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    requestedUrls.push(url);
    requestCount++;
    if (mode === 'offline') throw new Error('offline');
    if (url.endsWith('/en.json')) {
      if (mode === 'invalid') {
        return Response.json(prismLocaleEnvelope([{ slug: 'only-one', name: 'Only', type: 'video', provider: 'X', priceSummary: '$1/sec' }]));
      }
      return Response.json(
        prismLocaleEnvelope(sampleModels, mode === 'recovered' ? '1.2.0-recovered' : '1.1.0-test'),
      );
    }
    return new Response(null, { status: 404 });
  });

  // Initial offline failure returns empty rows and backs off for 60s.
  assert.deepEqual(await goPricing(), []);
  const callsAfterFirstFail = requestCount;
  now += 59_999;
  assert.deepEqual(await goPricing(), []);
  assert.equal(requestCount, callsAfterFirstFail);

  // Recovery fetches once for concurrent callers and normalizes Prism rows cleanly.
  now += 1;
  mode = 'valid';
  const [rows, concurrent] = await Promise.all([goPricing(), goPricing()]);
  assert.equal(rows.length, 5);
  assert.equal(rows, concurrent);
  assert.equal(rows.find((r) => r.slug === 'seedance-2-5')?.price, '$6.4–$11.7/1M vid');
  assert.equal(rows.find((r) => r.slug === 'gpt-6-3-astra')?.input, '$8');
  assert.equal(rows.find((r) => r.slug === 'gpt-6-3-astra')?.output, '$40');
  assert.equal(rows.find((r) => r.slug === 'tripo-3-0')?.icon, 'https://go.open-design.ai/model-icons/tripo.svg');

  const metaSnapshot = await goPricingWithMeta();
  assert.equal(metaSnapshot.source, 'prism');
  assert.equal(metaSnapshot.imageMicrosBySlug['nano-banana-3'], 33600);

  // After 1h TTL, malformed payload retains stale rows and backs off for 60s.
  now += 3_600_000;
  mode = 'invalid';
  assert.equal(await goPricing(), rows);
  const callsAfterInvalid = requestCount;
  now += 59_999;
  assert.equal(await goPricing(), rows);
  assert.equal(requestCount, callsAfterInvalid);

  // After backoff expires, next refresh recovers with fresh rows.
  now += 1;
  mode = 'recovered';
  const refreshed = await goPricing();
  assert.notEqual(refreshed, rows);
  assert.equal(refreshed.length, 5);

  // Production reads must strictly target r.open-design.ai and never fall back to dev.
  assert.ok(requestedUrls.every((u) => new URL(u).origin === 'https://r.open-design.ai'));
});
