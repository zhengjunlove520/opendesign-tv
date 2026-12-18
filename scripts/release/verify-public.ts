import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parse } from 'yaml';
import { compatFeedAssetName, compatPayloadPairs, downloadPrefixes, latestAliasPrefixes } from './channel.ts';
import { platforms, type Manifest } from './manifest.ts';

type Options = {
  pointersUpdated: boolean;
  full: boolean;
  readFeed: (name: string) => string;
  request?: typeof fetch;
  backoff?: number[];
  brandPrefix?: string;
};

// A 200 in response to a Range request may be the entire installer. Never
// buffer more than the expected body, even on an error or a chunked response.
async function readBounded(response: Response, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new Error('oversized response');
      chunks.push(chunk);
    }
  }
  return Buffer.concat(chunks);
}

export async function retryPublic(label: string, backoff: number[], run: () => Promise<void>) {
  for (let attempt = 0; ; attempt++) {
    try {
      await run();
      return;
    } catch (error) {
      const message = `${label}: ${error instanceof Error ? error.message : 'request failed'}`;
      if (attempt >= backoff.length) throw new Error(message);
      console.warn(`${message}. Retrying in ${backoff[attempt] / 1000}s`);
      await delay(backoff[attempt]);
    }
  }
}

export async function verifyPublic(manifest: Manifest, {
  pointersUpdated, full, readFeed, brandPrefix,
  request = fetch, backoff = [5_000, 15_000, 45_000, 90_000, 150_000],
}: Options) {
  const { channel, version, files } = manifest;
  const aliases = latestAliasPrefixes(brandPrefix ?? downloadPrefixes(manifest));
  const root = new URL('../', files[0].url);
  const checks: (() => Promise<void>)[] = [];

  function check(url: string, init: RequestInit, status: number, validate: (response: Response) => Promise<void> | void) {
    checks.push(() => retryPublic(url, backoff, async () => {
      const response = await request(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      try {
        if (response.status !== status) throw new Error(`HTTP ${response.status}, expected ${status}`);
        await validate(response);
      } finally {
        if (!response.bodyUsed) await response.body?.cancel();
      }
    }));
  }

  const mac = ['mac-x64', 'mac-arm64'].flatMap(id => {
    const installer = files.find(f => f.platform === id);
    return installer ? [installer.name.replace(/\.dmg$/, '.zip')] : [];
  });
  const windows = files.find(f => f.platform === 'win-x64')!;
  // Some early prereleases contained only installers. Never exempt stable
  // releases or accept a partial pair of feeds.
  const installersOnly = channel === 'test' && !files.some(f => /^(latest-mac|latest)\.yml$|\.zip$/.test(f.name));
  const zips = installersOnly ? [] : mac.map(name => {
    const zip = files.find(f => f.name === name);
    if (!zip) throw new Error(`Missing updater ZIP: ${name}`);
    return zip;
  });
  if (pointersUpdated && !installersOnly) {
    for (const [name, payloads] of [['latest-mac.yml', mac], ['latest.yml', [windows.name]]] as const) {
      const expected = readFeed(name);
      const yaml = parse(expected, { maxAliasCount: 0 });
      const urls = payloads.map(file => `${version}/${compatFeedAssetName(file, version, brandPrefix)}`);
      if (yaml?.version !== version || yaml.path !== urls[0] || !Array.isArray(yaml.files) ||
          yaml.files.length !== urls.length || urls.some((url, i) => yaml.files[i]?.url !== url)) {
        throw new Error(`Invalid version, path or URL order in ${name}`);
      }
      check(new URL(name, root).href, {}, 200, async response => {
        if (!response.headers.get('cache-control')?.split(',').some(value => value.trim().toLowerCase() === 'no-cache')) {
          throw new Error('expected Cache-Control: no-cache');
        }
        // Compare with the exact upload, including hashes and rollout percentage
        // so a cached same-version replacement cannot pass.
        const body = await readBounded(response, Buffer.byteLength(expected));
        if (!body.equals(Buffer.from(expected))) throw new Error('feed differs from uploaded YAML');
      });
    }
  }
  for (const { id, suffix } of platforms) {
    const file = files.find(f => f.platform === id);
    if (!file) continue;
    if (pointersUpdated && full) {
      // v0.1.0-test.2 shipped OpenTV-0.1.0-* installers without the tag suffix.
      const legacy = installersOnly && version.startsWith('0.1.0-') && file.name === 'OpenTV-0.1.0' + suffix;
      for (const prefix of aliases) {
        check(new URL('latest/' + prefix + suffix, root).href, { method: 'HEAD' }, 200, ({ headers }) => {
          if (headers.get('content-disposition') !== `attachment; filename="${file.name}"` ||
              (!legacy && !file.name.includes(`-${version}-`)) || Number(headers.get('content-length')) !== file.size) {
            throw new Error(`expected Content-Disposition for ${file.name} and ${file.size} bytes`);
          }
        });
      }
    }
  }
  function checkRange(url: string, size: number) {
    check(url, { headers: { Range: 'bytes=0-0' } }, 206, async response => {
      if (response.headers.get('content-range') !== `bytes 0-0/${size}` ||
          (await readBounded(response, 1)).length !== 1) {
        throw new Error(`expected Content-Range: bytes 0-0/${size} and one byte`);
      }
    });
  }
  for (const zip of zips) checkRange(zip.url, zip.size);
  for (const { compatUrl, size } of compatPayloadPairs(manifest, brandPrefix)) {
    if (compatUrl.endsWith('.blockmap')) {
      check(compatUrl, { method: 'HEAD' }, 200, ({ headers }) => {
        if (Number(headers.get('content-length')) !== size) throw new Error(`expected ${size} bytes`);
      });
    } else {
      checkRange(compatUrl, size);
    }
  }
  const results = await Promise.allSettled(checks.map(run => run()));
  const failures = results.flatMap(result => result.status === 'rejected' ? [result.reason.message] : []);
  if (failures.length) throw new Error(failures.join('\n'));
  return checks.length;
}

if (import.meta.main) {
  const dir = join(process.env.RUNNER_TEMP!, 'opentv-release');
  const updated = process.env.POINTERS_UPDATED;
  const full = process.env.FULL;
  if (!['true', 'false'].includes(updated ?? '') || !['true', 'false'].includes(full ?? '') ||
      (full === 'true' && updated !== 'true')) throw new Error('Invalid channel pointer result');
  const manifest: Manifest = JSON.parse(readFileSync(join(dir, 'latest.json'), 'utf8'));
  const count = await verifyPublic(manifest, {
    pointersUpdated: updated === 'true', full: full === 'true',
    readFeed: name => readFileSync(join(dir, name), 'utf8'),
  });
  const message = `Verified ${count} public endpoints for ${manifest.tag}` +
    (full === 'true' ? '.' : updated === 'true' ? ' (staged, installer links unchanged).' : ' (backfill, channel pointers unchanged).');
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n\n');
}
