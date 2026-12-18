import assert from 'node:assert/strict';
import test from 'node:test';
import { createGithubStarsRelay, failureCooldown, OPENTV_STARS_REPOSITORY } from '../server/github-stars.ts';
import { BRAND, brandViteDefine } from '../shared/brand.ts';
import { createTestViteModuleLoader } from './helpers/vite-loader.ts';

test('repository links and star requests follow the Vite override without using the default relay', async t => {
  assert.equal(OPENTV_STARS_REPOSITORY, BRAND.repositorySlug);
  const plain = await createTestViteModuleLoader(t, { configFile: false });
  const fallback = await plain.ssrLoadModule('/web/src/utils/githubRepository.ts');
  assert.equal(fallback.OPENTV_GITHUB_REPOSITORY, `https://github.com/${BRAND.repositorySlug}`);
  const vite = await createTestViteModuleLoader(t, { define: brandViteDefine({ GITHUB_REPOSITORY: 'example/studio' }) });
  const client = await vite.ssrLoadModule('/src/utils/githubRepository.ts');
  assert.equal(client.OPENTV_GITHUB_REPOSITORY, 'https://github.com/example/studio');
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ stargazers_count: 73 });
  });
  assert.equal(await client.readRepositoryStars(), 73);
  assert.deepEqual(calls, ['https://api.github.com/repos/example/studio']);
});

test('forks never fall back to the default star snapshot and honor an explicit snapshot including zero', async t => {
  const load = async (slug: string, snapshot: string) => {
    const vite = await createTestViteModuleLoader(t, {
      define: { ...brandViteDefine({ GITHUB_REPOSITORY: slug }), 'import.meta.env.VITE_OPENTV_GITHUB_STARS': JSON.stringify(snapshot) },
    });
    return vite.ssrLoadModule('/src/utils/githubRepository.ts');
  };
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
  const fork = await load('example/studio', '');
  assert.equal(fork.peekRepositoryStars(), undefined);
  assert.equal(await fork.readRepositoryStars(), undefined);
  assert.equal((await load('example/studio', '0')).peekRepositoryStars(), 0);
  assert.equal((await load(BRAND.repositorySlug, '')).peekRepositoryStars(), 6);
});

test('github stars relay caches successful fetches and honors refresh window', async () => {
  let calls = 0;
  let currentTime = 1_700_000_000_000;
  const read = createGithubStarsRelay({
    now: () => currentTime,
    fetcher: async () => {
      calls += 1;
      return new Response(JSON.stringify({ stargazers_count: 42 + calls }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
  });

  const first = await read();
  assert.deepEqual(first, {
    repository: OPENTV_STARS_REPOSITORY,
    stars: 43,
    fetchedAt: new Date(currentTime).toISOString(),
  });
  assert.equal(calls, 1);

  currentTime += 60_000;
  const cached = await read();
  assert.equal(cached?.stars, 43);
  assert.equal(calls, 1);

  currentTime += 5 * 60_000;
  const refreshed = await read();
  assert.equal(refreshed?.stars, 44);
  assert.equal(calls, 2);
});

test('github stars relay backs off on rate limit and keeps last known count', async () => {
  let calls = 0;
  let currentTime = 1_700_000_000_000;
  const read = createGithubStarsRelay({
    now: () => currentTime,
    fetcher: async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ stargazers_count: 100 }), { status: 200 });
      }
      return new Response('rate limited', {
        status: 403,
        headers: { 'retry-after': '600' },
      });
    },
  });

  assert.equal((await read())?.stars, 100);
  currentTime += 6 * 60_000;
  assert.equal((await read())?.stars, 100);
  assert.equal(calls, 2);

  // Within the 600s Retry-After cooldown, no second upstream fetch should occur.
  currentTime += 60_000;
  assert.equal((await read())?.stars, 100);
  assert.equal(calls, 2);
});

test('failureCooldown honors Retry-After and X-RateLimit-Reset bounds', () => {
  const now = 1_700_000_000_000;
  const retryAfterRes = new Response('', { status: 429, headers: { 'retry-after': '900' } });
  assert.equal(failureCooldown(retryAfterRes, now), 900_000);

  const resetEpochSec = Math.floor((now + 1_200_000) / 1000);
  const resetRes = new Response('', {
    status: 403,
    headers: { 'x-ratelimit-reset': String(resetEpochSec) },
  });
  assert.ok(failureCooldown(resetRes, now) >= 1_199_000);
});
