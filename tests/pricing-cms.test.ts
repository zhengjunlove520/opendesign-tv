import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getOpenTvPricingConfig, resetPricingCmsCache } from '../server/pricing-cms.ts';
import { resetGoPricingCache } from '../server/go-pricing.ts';
import {
  DEFAULT_REPEAT_TIERS,
  desktopPricingResourceSchema,
  PRISM_COROUTER_MODELS_RESOURCE_ID,
  PRISM_SHARED_PRICING_RESOURCE_ID,
} from '../shared/prism-pricing.ts';

test('Prism cannot lower the AMR checkout minimum or discard valid custom limits', () => {
  assert.equal(desktopPricingResourceSchema.parse({ minCustomUsd: 5 }).minCustomUsd, 10);
  assert.equal(desktopPricingResourceSchema.parse({ minCustomUsd: 15 }).minCustomUsd, 15);
});

function envelope(
  resourceId: string,
  environment: 'prod' | 'dev',
  locale: string,
  schemaVersion: number,
  version: string,
  content: unknown,
) {
  return {
    localeVersion: 'v1',
    resourceId,
    environment,
    channel: 'default',
    publicationId: '50765685-f48c-4b4a-8364-21ee34a86e7f',
    generation: 1,
    versionId: 'ver_a201c064c4eabb660583742cabc1b829',
    versionRevision: 1,
    version,
    schemaId: '072a3873-7275-46f5-8627-5d96de3b800a',
    schemaVersion,
    defaultLocale: 'en',
    locale,
    content,
  };
}

const sampleModels = [
  { slug: 'seedance-2-5', name: 'Seedance 2.5', type: 'video', provider: 'ByteDance', priceSummary: '$6.4/1M vid tok' },
  { slug: 'elevenlabs-v3', name: 'ElevenLabs V3', type: 'audio', provider: 'ElevenLabs', priceSummary: '$0.1 / 1K chars' },
  {
    slug: 'nano-banana-3',
    name: 'Nano Banana 3',
    type: 'image',
    provider: 'Google',
    priceSummary: '$0.04/img',
    imageGenRows: [{ key: '1K', label: '1K resolution (default)', rate: 0.04 }],
  },
  { slug: 'tripo-3-0', name: 'Tripo 3.0', type: '3d', provider: 'Tripo', priceSummary: '$0.3 / gen' },
  { slug: 'gpt-6-3-astra', name: 'GPT-6.3 Astra', type: 'llm', provider: 'OpenAI', input: 8, output: 40 },
];

test('merges shared pricing v6 campaign.topup.tiers, corouterModels micros, and optional desktop pricing resource', async (t) => {
  resetPricingCmsCache();
  resetGoPricingCache();

  const desktopResourceId = '11111111-2222-4333-8444-555555555555';
  const requestedOrigins: string[] = [];

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    requestedOrigins.push(url.origin);
    if (url.pathname.includes(PRISM_SHARED_PRICING_RESOURCE_ID) && url.pathname.endsWith('/zh.json')) {
      return Response.json(
        envelope(PRISM_SHARED_PRICING_RESOURCE_ID, 'dev', 'zh', 7, '2.0.0-v6', {
          plans: [],
          models: [],
          faqs: [],
          campaign: {
            enabled: true,
            topup: {
              tiers: [
                { title: '重度', badge: '赠 22%', amountUsd: 1000, bonusPercent: 22 },
                { title: '轻量', badge: '赠 12%', amountUsd: 200, bonusPercent: 12 },
              ],
            },
          },
        }),
      );
    }
    if (url.pathname.includes(PRISM_COROUTER_MODELS_RESOURCE_ID) && url.pathname.endsWith('/en.json')) {
      return Response.json(
        envelope(PRISM_COROUTER_MODELS_RESOURCE_ID, 'dev', 'en', 2, '1.1.0-models', { models: sampleModels }),
      );
    }
    if (url.pathname.includes(desktopResourceId) && url.pathname.endsWith('/zh.json')) {
      return Response.json(
        envelope(desktopResourceId, 'dev', 'zh', 1, '1.0.0-desktop', {
          presetsUsd: [25, 50, 100, 250, 500],
          minCustomUsd: 15,
          largeAmountThresholdUsd: 1500,
          firstTopUpBonusPercent: 60,
          salesContactEmail: 'enterprise@open-design.ai',
          copy: { title: 'OpenTV 余额充值' },
        }),
      );
    }
    return new Response(null, { status: 404 });
  });

  const config = await getOpenTvPricingConfig({
    environment: 'dev',
    locale: 'zh-CN',
    desktopPricingResourceId: desktopResourceId,
  });

  assert.equal(config.source, 'prism');
  assert.equal(config.environment, 'dev');
  assert.equal(config.locale, 'zh');
  assert.deepEqual(config.presetsUsd, [25, 50, 100, 250, 500]);
  assert.equal(config.minCustomUsd, 15);
  assert.equal(config.largeAmountThresholdUsd, 1500);
  assert.equal(config.firstTopUpBonusPercent, 60);
  assert.equal(config.salesContactEmail, 'enterprise@open-design.ai');
  assert.deepEqual(config.copyOverrides, { title: 'OpenTV 余额充值' });
  assert.deepEqual(config.repeatTiers, [
    { minimum: 200, percent: 12, title: '轻量', badge: '赠 12%' },
    { minimum: 1000, percent: 22, title: '重度', badge: '赠 22%' },
  ]);
  assert.equal(config.modelMicrosBySlug['nano-banana-3'], 40000);
  assert.equal(config.meta.sharedPricingVersion, '2.0.0-v6');
  assert.equal(config.meta.sharedPricingSchemaVersion, 7);
  assert.equal(config.meta.modelsCatalogVersion, '1.1.0-models');
  assert.equal(config.meta.desktopPricingVersion, '1.0.0-desktop');
  assert.ok(requestedOrigins.every((origin) => origin === 'https://prism.example.invalid'));
});

test('supports v5 shared pricing payloads cleanly and never falls back from prod to dev', async (t) => {
  resetPricingCmsCache();
  resetGoPricingCache();

  const requestedOrigins: string[] = [];

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    requestedOrigins.push(url.origin);
    if (url.pathname.includes(PRISM_SHARED_PRICING_RESOURCE_ID) && url.pathname.endsWith('/en.json')) {
      return Response.json(
        envelope(PRISM_SHARED_PRICING_RESOURCE_ID, 'prod', 'en', 5, '1.0.19-v5', {
          plans: [{ id: 'go' }],
          models: [],
          faqs: [],
        }),
      );
    }
    return new Response(null, { status: 404 });
  });

  const v5Config = await getOpenTvPricingConfig({ environment: 'prod', locale: 'en-US' });
  assert.equal(v5Config.source, 'prism');
  assert.equal(v5Config.meta.sharedPricingSchemaVersion, 5);
  assert.deepEqual(v5Config.repeatTiers, DEFAULT_REPEAT_TIERS);
  assert.ok(requestedOrigins.every((origin) => origin === 'https://r.open-design.ai'));

  // When Prism is completely unreachable in prod, fail closed to bundled fallback without touching dev.
  resetPricingCmsCache();
  resetGoPricingCache();
  const offlineOrigins: string[] = [];

  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    offlineOrigins.push(url.origin);
    return new Response(null, { status: 503 });
  });

  const offlineConfig = await getOpenTvPricingConfig({ environment: 'prod', locale: 'ja-JP' });
  assert.equal(offlineConfig.source, 'fallback');
  assert.equal(offlineConfig.locale, 'ja');
  assert.deepEqual(offlineConfig.repeatTiers, DEFAULT_REPEAT_TIERS);
  assert.ok(offlineOrigins.every((origin) => origin === 'https://r.open-design.ai'));

  // `off` mode makes zero network requests.
  const offOrigins: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    offOrigins.push(url.origin);
    return new Response(null, { status: 503 });
  });
  const offConfig = await getOpenTvPricingConfig({ environment: 'off', locale: 'ko-KR' });
  assert.equal(offConfig.source, 'fallback');
  assert.equal(offConfig.environment, 'off');
  assert.equal(offOrigins.length, 0);
});
