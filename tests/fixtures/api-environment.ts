import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ApiEnvironment } from '../../shared/api-environment.ts';

const [build, expected, next] = process.argv.slice(2);
if (build === 'candidate') {
  Object.assign(globalThis, await import('../../desktop/src/candidate.ts'));
} else if (build === 'release' || build === 'test-feed') {
  Object.assign(globalThis, { __OPENTV_DESKTOP_ENV__: { environment: 'prod', testChannel: build === 'test-feed' } });
}
const { API_ENV, desktopEnvironment, withApiEnvironment } = await import('../../shared/api-environment.ts');
const { isAllowedWebExternalUrl } = await import('../../shared/external-urls.ts');
const { safeRechargeUrl, rechargeIntentUrl } = await import('../../shared/link-billing.ts');
const { cleanOpenDesignOutboundUrl, buildOpenDesignOutboundUrl } = await import('../../shared/tracking-config.ts');
const { getOpenTvConfigPath } = await import('../../server/providers/store.ts');
const provider = await import('../../server/providers/opendesign.ts');
const { resolvePricingPrismEnv } = await import('../../shared/prism-pricing.ts');
const { PrismTemplateCatalog } = await import('../../server/projects/prism-templates.ts');
const { SkillStore } = await import('../../server/skills/store.ts');
const test = expected === 'test';
const api = test ? 'https://api.qa.example.invalid' : 'https://amr-api.open-design.ai';
const link = test ? 'https://link.qa.example.invalid' : 'https://amr-link.open-design.ai';
const web = test ? 'https://web.qa.example.invalid' : 'https://open-design.ai';
const other = test ? 'https://open-design.ai' : 'https://web.qa.example.invalid';
const go = test ? 'https://go.qa.example.invalid/' : 'https://go.open-design.ai/';
const candidate = desktopEnvironment?.candidate;
const { resolveRuntimeStatePath } = await import('../../server/mcp/runtime-path.ts');
const runtimeDir = build === 'test-feed' ? path.join(os.homedir(), '.opentv', 'desktop-candidate', 'prod')
  : candidate?.home ?? path.join(os.homedir(), '.opentv');
assert.equal(resolveRuntimeStatePath(), path.join(runtimeDir, 'runtime.json'));
if (candidate || build === 'test-feed') {
  assert.equal(resolveRuntimeStatePath({ OPENTV_RUNTIME_PATH: 'shared' }), path.join(runtimeDir, 'runtime.json'));
  const { DesktopSidecarManager } = await import('../../desktop/src/sidecar.ts');
  assert.equal(new DesktopSidecarManager({ appRoot: '.', projectsDir: '.' }).preferredPort, 0);
}
assert.equal(API_ENV, expected);
assert.deepEqual(provider.resolveAmrProfile(), {
  profileName: expected, apiUrl: api, linkUrl: link, loginUrl: web + '/cloud/login',
});
assert.equal(Boolean(candidate), build === 'candidate');
assert.equal(withApiEnvironment('<html lang="en">').includes('data-api-env="test"'), test);
assert.equal(cleanOpenDesignOutboundUrl('go'), go);
assert.equal(cleanOpenDesignOutboundUrl('pricing', 'zh'), web + '/zh/pricing/');
assert.equal(cleanOpenDesignOutboundUrl('billing_plan'), web + '/cloud/dashboard?billing=plan');
assert.equal(buildOpenDesignOutboundUrl({
  target: 'billing_recharge', hookId: 'settings_subscription_recharge',
  billingWorkspaceId: 'workspace', telemetryEnabled: false,
}).url, web + '/cloud/dashboard?billing=recharge&workspaceId=workspace');
assert.equal(isAllowedWebExternalUrl('https://open-design.ai/cloud/login'), !test);
assert.equal(isAllowedWebExternalUrl(web + '/cloud/login'), true);
assert.equal(resolvePricingPrismEnv(), test ? 'dev' : 'prod');
assert.equal(rechargeIntentUrl('sample'), web + '/cloud/login?intentId=sample');
assert.throws(() => rechargeIntentUrl('sample', other + '/cloud/login'), /environment mismatch/);
assert.equal(safeRechargeUrl(other + '/cloud/login'), go);
assert.equal(safeRechargeUrl(web + '/cloud/login'), web + '/cloud/login');
assert.equal(provider.authorizationUrl(other + '/cloud/cli/activate'), undefined);
assert.equal(provider.authorizationUrl(web + '/cloud/login?token=unsafe'), undefined);
if (candidate) assert.equal(getOpenTvConfigPath(), path.join(candidate.home, 'config.json'));

const origins = new Set<string>();
const catalog = new PrismTemplateCatalog({
  fetcher: async url => { origins.add(new URL(String(url)).origin); return new Response(null, { status: 404 }); },
});
await catalog.sync();
if (test) {
  await assert.rejects(catalog.downloadVerifiedBundle({
    id: 'mock', bundleUrl: 'https://releases.open-design.ai/mock.zip', bundleSha256: '0'.repeat(64),
  }), /untrusted/);
}
assert.deepEqual([...origins], [test ? 'https://prism.qa.example.invalid' : 'https://r.open-design.ai']);

const skillUrls: string[] = [];
const skills = new SkillStore({
  sourceMode: 'hosted',
  includeCustom: false,
  fetcher: async url => { skillUrls.push(String(url)); return new Response(null, { status: 404 }); },
});
const listing = await skills.listCatalog({ refresh: true });
assert.ok(listing.skills.length > 0);
assert.deepEqual(skillUrls, test ? [] : ['https://releases.open-design.ai/open-tv/skills/main/catalog.json']);
if (test) assert.equal(listing.source.mode, 'repository');

const vela = process.env.OPENTV_VELA_BIN!;
const home = candidate?.velaHome ?? process.env.AMR_HOME!;
const commands = path.join(os.homedir(), 'commands');
writeFileSync(commands, '');
writeFileSync(vela, `#!/bin/sh
if [ "$1" = --version ]; then echo mock; exit; fi
[ "$VELA_PROFILE" = "${expected}" ] && [ "$OPEN_DESIGN_AMR_PROFILE" = "${expected}" ] &&
[ "$VELA_API_URL" = "${api}" ] && [ "$VELA_LINK_URL" = "${link}" ] &&
[ "$AMR_HOME" = "${home}" ] || exit 2
echo "$1" >> "$HOME/commands"
if [ "$1" = login ]; then
  echo "Open this URL to continue:"
  echo "${web}/cloud/cli/activate"
  sleep 10
fi
exit 1
`, { mode: 0o700 });

const requests: string[] = [];
globalThis.fetch = async (input, init) => {
  const { origin, pathname } = new URL(String(input));
  const key = new Headers(init?.headers).get('Authorization');
  requests.push(origin + pathname);
  if (key !== 'Bearer mock-' + expected + (origin === link ? '-runtime' : '-control')) {
    requests.push('wrong credential');
  }
  if (pathname === '/api/v1/workspaces') return Response.json({ items: [] });
  if (pathname === '/api/v1/billing/summary') return Response.json({ balanceUsd: 12 });
  if (pathname === '/v1/models') return Response.json({ data: [{ id: expected, architecture: { output_modalities: ['text'] } }] });
  if (pathname === '/api/v1/media/models') return Response.json({ models: [] });
  if (pathname === '/api/v1/media/images/generations') return Response.json({}, { status: 402 });
  throw new Error('Unexpected mock request');
};

assert.equal((await provider.getAccountStatus(true)).signedIn, false);
assert.equal(requests.length, 0);
assert.equal((await provider.startLogin({ requireAuthUrl: true })).authUrl, web + '/cloud/cli/activate');
provider.cancelPendingLogin();
mkdirSync(home, { recursive: true });
const profile = { controlKey: 'mock-' + expected + '-control', runtimeKey: 'mock-' + expected + '-runtime' };
const save = (extra = {}) => writeFileSync(path.join(home, 'config.json'), JSON.stringify({
  profiles: { [test ? 'prod' : 'test']: { controlKey: 'wrong-profile' }, [expected]: { ...profile, ...extra } },
}));
save();
assert.equal((await provider.getAccountStatus(true)).billing?.balanceUsd, 12);
assert.ok((await provider.listOpenDesignModels(true)).some(model => model.id === 'opendesign:' + expected));
await assert.rejects(provider.generateOpenDesignImage({ model: 'fixture', prompt: 'mock' }));
assert.deepEqual(new Set(requests), new Set([
  api + '/api/v1/workspaces', api + '/api/v1/billing/summary', api + '/api/v1/media/models',
  api + '/api/v1/media/images/generations', link + '/v1/models',
]));
await provider.logoutOpenDesign();
assert.deepEqual(new Set(readFileSync(commands, 'utf8').trim().split('\n')), new Set(['login', 'whoami', 'logout']));
const before = requests.length;
for (const extra of [
  { apiUrl: test ? 'https://amr-api.open-design.ai' : 'https://api.qa.example.invalid' },
  { linkBaseUrl: test ? 'https://amr-link.open-design.ai' : 'https://link.qa.example.invalid' },
]) {
  save(extra);
  await assert.rejects(provider.getAccountStatus(true), /do not match/);
}
assert.equal(requests.length, before);
save();
if (next) {
  const abandoned = path.join(home, 'handoff-Abc123');
  mkdirSync(abandoned);
  writeFileSync(path.join(abandoned, 'config.json'), 'interrupted');
  const shared = path.join(process.env.AMR_HOME!, 'config.json');
  const previous = readFileSync(shared, 'utf8');
  candidate!.saveSelection(next as ApiEnvironment);
  assert.equal(existsSync(home), false);
  assert.equal(readFileSync(shared, 'utf8'), previous);
}
