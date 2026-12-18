import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';
import { createHash, X509Certificate } from 'node:crypto';
import { get } from 'node:https';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { BRAND } from '../../shared/brand.ts';
import { digest, serveUpdate } from './feed.mjs';

for (const [platform, manifest, suffix] of [
  ['win32', 'latest.yml', 'win-x64-setup.exe'],
  ['darwin', 'latest-mac.yml', 'mac-arm64.zip'],
]) {
  test(platform + ' fixture validates the candidate and only serves declared files on loopback', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'desktop-feed-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const name = BRAND.artifactPrefix + '-0.2.10-' + suffix;
    const path = join(dir, name);
    await writeFile(path, '0123456789');
    await writeFile(path + '.blockmap', 'map');
    const metadata = { version: '0.2.10', files: [{ url: name, sha512: await digest(path, 'sha512', 'base64'), size: 10 }] };
    await writeFile(join(dir, manifest), JSON.stringify(metadata));
    const options = { platform, arch: 'arm64' };
    for (const previous of ['0.2.10', '0.3.0', 'bad']) await assert.rejects(serveUpdate(dir, previous, options));
    const feed = await serveUpdate(dir, '0.2.9', options);
    t.after(() => feed.close());
    assert.equal(new URL(feed.url).hostname, '127.0.0.1');
    feed.setOffline(true);
    assert.equal((await fetch(feed.url + manifest)).status, 503);
    feed.setOffline(false);
    const info = await (await fetch(feed.url + manifest + '?noCache=1')).json();
    assert.equal(info.files[0].url, '0.2.10/' + name);
    const payload = feed.url + info.files[0].url;
    assert.equal(await (await fetch(payload + '.blockmap')).text(), 'map');
    assert.equal(await (await fetch(payload)).text(), '0123456789');
    const range = await fetch(payload, { headers: { Range: 'bytes=2-4' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-range'), 'bytes 2-4/10');
    assert.equal(await range.text(), '234');
    assert.equal((await fetch(payload, { headers: { Range: 'bytes=20-' } })).status, 416);
    assert.equal((await fetch(feed.url + name)).status, 404);
    assert.equal((await fetch(payload, { method: 'POST' })).status, 405);
    assert.deepEqual(feed.stats, { manifests: 1, ranges: 1, full: 1, maps: 1 });
    await writeFile(path, '9876543210');
    await assert.rejects(serveUpdate(dir, '0.2.9', options));
    metadata.files[0].url = 'https://example.invalid/' + name;
    await writeFile(join(dir, manifest), JSON.stringify(metadata));
    await assert.rejects(serveUpdate(dir, '0.2.9', options), /Missing update file/);
  });
}

test('packaged baselines see the stable feed on pinned loopback HTTPS, initially offline', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-feed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = 'OpenDesign-TV-0.1.4-mac-x64.zip';
  const path = join(dir, name);
  await writeFile(path, '0123456789');
  await writeFile(path + '.blockmap', 'map');
  const file = { url: name, size: 10, sha512: await digest(path, 'sha512', 'base64') };
  await writeFile(join(dir, 'latest-mac.yml'), JSON.stringify({ version: '0.1.4', files: [file] }));
  for (const previous of ['0.1.2', '0.1.3']) {
    const feed = await serveUpdate(dir, previous, { platform: 'darwin', arch: 'x64', packaged: true });
    t.after(() => feed.close());
    const { port, protocol, hostname } = new URL(feed.url);
    assert.equal(protocol, 'https:');
    assert.equal(hostname, '127.0.0.1');
    const host = 'releases.open-design.ai';
    const prefix = '/opentv/desktop/stable/';
    const spki = new X509Certificate(feed.cert).publicKey.export({ format: 'der', type: 'spki' });
    assert.deepEqual(feed.args, [
      '--host-resolver-rules=MAP ' + host + ' 127.0.0.1:' + port + ', MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--ignore-certificate-errors-spki-list=' + createHash('sha256').update(spki).digest('base64'),
    ]);
    function request(path, authority = host) {
      return new Promise((resolve, reject) => {
        get({ hostname, port, path, ca: feed.cert, servername: host, headers: { Host: authority } }, res => {
          let body = '';
          res.on('data', chunk => { body += chunk; });
          res.on('end', () => resolve([res.statusCode, body]));
        }).on('error', reject);
      });
    }
    const manifest = prefix + 'latest-mac.yml?noCache=1';
    assert.equal((await request(manifest))[0], 503);
    assert.equal(feed.offlineChecks, 1);
    feed.setOffline(false);
    assert.equal((await request('/opentv/desktop/test/latest-mac.yml'))[0], 404);
    assert.equal((await request(manifest, 'other.invalid'))[0], 404);
    assert.equal((await request(manifest, host + ':8443'))[0], 404);
    assert.equal((await request(manifest, host.toUpperCase() + ':443'))[0], 200);
    assert.equal((await request(manifest, host.toUpperCase()))[0], 200);
    const [status, body] = await request(manifest);
    assert.equal(status, 200);
    assert.deepEqual(await request(prefix + JSON.parse(body).files[0].url), [200, '0123456789']);
  }
});

test('NSIS can request the older blockmap even for a release that shipped only an installer', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'desktop-nsis-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const old = 'OpenDesign-TV-0.1.2-win-x64-setup.exe';
  const name = old.replace('0.1.2', '0.1.4');
  const path = join(dir, name);
  await writeFile(join(dir, old), 'baseline');
  await writeFile(path, 'candidate');
  await writeFile(path + '.blockmap', 'map');
  const file = { url: name, size: 9, sha512: await digest(path, 'sha512', 'base64') };
  await writeFile(join(dir, 'latest.yml'), JSON.stringify({ version: '0.1.4', files: [file] }));
  const feed = await serveUpdate(dir, '0.1.2', { platform: 'win32', oldDirectory: dir, work: dir });
  t.after(() => feed.close());
  const response = await fetch(feed.url + '0.1.2/' + old + '.blockmap');
  assert.equal(response.status, 200);
  const map = JSON.parse(gunzipSync(await response.arrayBuffer()));
  assert.deepEqual(map.files[0].sizes, [8]);
  assert.equal(await readFile(join(dir, old), 'utf8'), 'baseline');
  assert.equal(feed.requireRanges, true);
  await writeFile(join(dir, old + '.blockmap'), 'published map');
  const published = await serveUpdate(dir, '0.1.2', { platform: 'win32', oldDirectory: dir });
  t.after(() => published.close());
  assert.equal(published.requireRanges, true);
  assert.equal(await (await fetch(published.url + '0.1.2/' + old + '.blockmap')).text(), 'published map');
});

test('a full installer sent as HTTP 206 is not evidence of differential reuse', async t => {
  const { stageUpdate } = await import('./upgrade-driver.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'desktop-ranges-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = 'OpenDesign-TV-0.1.4-win-x64-setup.exe';
  const path = join(dir, name);
  await writeFile(path, 'candidate');
  await writeFile(path + '.blockmap', 'map');
  await writeFile(join(dir, name.replace('0.1.4-', '0.1.2-') + '.blockmap'), 'old map');
  const file = { url: name, size: 9, sha512: await digest(path, 'sha512', 'base64') };
  await writeFile(join(dir, 'latest.yml'), JSON.stringify({ version: '0.1.4', files: [file] }));
  for (const ranges of [['0-'], ['0-3', '4-8'], ['0-2', '6-7']]) {
    const feed = await serveUpdate(dir, '0.1.2', { platform: 'win32', oldDirectory: dir, work: dir });
    t.after(() => feed.close());
    feed.setOffline(true);
    const page = {
      async evaluate() {
        const manifest = await fetch(feed.url + 'latest.yml');
        if (manifest.status === 503) return;
        const url = feed.url + (await manifest.json()).files[0].url;
        for (const range of ranges) {
          const response = await fetch(url, { headers: { Range: 'bytes=' + range } });
          assert.equal(response.status, 206);
          await response.arrayBuffer();
        }
      },
    };
    const staged = stageUpdate(page, { version: '0.1.2', displayName: 'OpenDesign TV' }, feed, async () => {});
    if (ranges[0] === '0-2') await staged;
    else await assert.rejects(staged, /differential/);
    assert.equal(feed.stats.full, 0);
    assert.equal(feed.stats.ranges, ranges.length);
  }
});

for (const [previous, version, compat, oldPrefix, served] of [
  ['0.1.1', '0.1.4', false, 'OpenDesign-TV', 'OpenDesign-TV'],
  ['0.1.2', '0.1.4', false, 'OpenDesign-TV', 'OpenDesign-TV'],
  ['0.1.3', '0.1.4', false, 'OpenDesign-TV', 'OpenDesign-TV'],
  ['0.1.3-test.3', '0.1.4-test.1', false, 'OpenDesign-TV', 'OpenDesign-TV'],
  ['0.1.4', '0.1.5', true, 'OpenTV', 'OpenDesign-TV'],
  ['0.1.5', '0.2.0', false, 'OpenTV', 'OpenTV'],
]) {
  test(`upgrade from ${previous} to ${version} serves the requested payload and both blockmap generations`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'desktop-feed-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const name = `OpenTV-${version}-mac-arm64.zip`;
    const path = join(dir, name);
    await writeFile(path, 'payload');
    await writeFile(path + '.blockmap', 'new');
    await writeFile(join(dir, `${oldPrefix}-${previous}-mac-arm64.zip.blockmap`), 'old');
    const files = [{ url: name, size: 7, sha512: await digest(path, 'sha512', 'base64') }];
    await writeFile(join(dir, 'latest-mac.yml'), JSON.stringify({ version, files }));
    const options = { platform: 'darwin', arch: 'arm64', oldDirectory: dir, compat };
    if (version.includes('-')) await assert.rejects(serveUpdate(dir, previous, { ...options, stableOnly: true }));
    const feed = await serveUpdate(dir, previous, options);
    t.after(() => feed.close());
    const info = await (await fetch(feed.url + 'latest-mac.yml')).json();
    assert.equal(info.path, `${version}/${served}-${version}-mac-arm64.zip`);
    assert.equal(info.files[0].url, info.path);
    const url = feed.url + info.path;
    assert.equal(await (await fetch(url)).text(), 'payload');
    assert.equal(await (await fetch(url + '.blockmap')).text(), 'new');
    assert.equal(await (await fetch(url.replaceAll(version, previous) + '.blockmap')).text(), 'old');
  });
}

test('a new artifact prefix supports both the candidate and baseline blockmap', async t => {
  const previous = BRAND.artifactPrefix;
  t.after(() => { BRAND.artifactPrefix = previous; });
  BRAND.artifactPrefix = 'Example-Studio';
  const dir = await mkdtemp(join(tmpdir(), 'desktop-feed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = 'Example-Studio-0.1.5-mac-arm64.zip';
  const path = join(dir, name);
  await writeFile(path, 'payload');
  await writeFile(path + '.blockmap', 'new');
  await writeFile(join(dir, 'Example-Studio-0.1.4-mac-arm64.zip.blockmap'), 'old');
  const files = [{ url: name, size: 7, sha512: await digest(path, 'sha512', 'base64') }];
  await writeFile(join(dir, 'latest-mac.yml'), JSON.stringify({ version: '0.1.5', files }));
  const feed = await serveUpdate(dir, '0.1.4', { platform: 'darwin', arch: 'arm64', oldDirectory: dir, compat: true });
  t.after(() => feed.close());
  const info = await (await fetch(feed.url + 'latest-mac.yml')).json();
  assert.equal(info.path, '0.1.5/OpenDesign-TV-0.1.5-mac-arm64.zip');
  assert.equal(await (await fetch(feed.url + info.path.replaceAll('0.1.5', '0.1.4') + '.blockmap')).text(), 'old');
});
