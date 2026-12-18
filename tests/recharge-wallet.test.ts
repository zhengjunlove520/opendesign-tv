import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pricingContext } from '../web/src/tracking/pricing.ts';
import { readRechargeWallet } from '../server/recharge-wallet.ts';

const apiUrl = 'https://example.invalid/';
const token = 'private-control-key';
const current = {
  workspaceId: 'team/a',
  activeWorkspaceId: 'team/a',
  workspaceMemberId: 'member',
  workspaceName: 'Team A', role: 'owner', lifecycleState: 'active', permissions: { canManageBilling: true },
};
const snapshot = {
  workspaceId: current.workspaceId,
  workspaceMemberId: current.workspaceMemberId,
  apiWallet: { enabled: true, balanceUsd: '1.0050', memberGrantBalanceUsd: '100', keyFundingStatus: 'available' },
  wallet: { balanceUsd: '90' },
  plan: { tier: 'free' }, permissions: { canRecharge: true },
};

test('reads only the current API wallet with the control key and no workspace override', async (t) => {
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init));
    return Response.json(requests.length === 1 ? current : snapshot);
  });
  assert.deepEqual(await readRechargeWallet(apiUrl, token), {
    workspaceId: current.workspaceId, workspaceName: current.workspaceName, balanceCents: 101, canRecharge: true,
  });
  assert.deepEqual(requests.map((request) => request.url), [
    `${apiUrl}api/v1/workspaces/current`,
    `${apiUrl}api/v1/workspaces/team%2Fa/billing/snapshot`,
  ]);
  for (const request of requests) {
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'error');
    assert.deepEqual(Object.fromEntries(request.headers), { accept: 'application/json', authorization: `Bearer ${token}` });
  }
});

test('zero balance is valid and missing or denied permissions cannot authorize a recharge', async (t) => {
  for (const permissions of [undefined, { canRecharge: false }]) {
    const response = { ...snapshot, permissions, apiWallet: { ...snapshot.apiWallet, balanceUsd: '0' } };
    const mock = t.mock.method(globalThis, 'fetch', async (url: string) =>
      Response.json(url.endsWith('/current') ? current : response));
    const wallet = await readRechargeWallet(apiUrl, token);
    assert.equal(wallet.balanceCents, 0);
    assert.equal(wallet.canRecharge, false);
    mock.mock.restore();
  }
});

for (const [name, body, status] of [
  ['different workspace', { ...snapshot, workspaceId: 'personal' }, 409],
  ['different member', { ...snapshot, workspaceMemberId: 'someone-else' }, 409],
  ['missing API wallet', { ...snapshot, apiWallet: undefined }, 502],
  ['disabled API wallet', { ...snapshot, apiWallet: { enabled: false } }, 403],
  ['invalid balance', { ...snapshot, apiWallet: { enabled: true, balanceUsd: '1e2' } }, 502],
  ['unsafe cents', { ...snapshot, apiWallet: { enabled: true, balanceUsd: '9007199254740992' } }, 502],
] as const) {
  test(`rejects ${name} without a fallback`, async (t) => {
    const mock = t.mock.method(globalThis, 'fetch', async (url: string) =>
      Response.json(url.endsWith('/current') ? current : body));
    await assert.rejects(readRechargeWallet(apiUrl, token), { status });
    assert.equal(mock.mock.callCount(), 2);
  });
}

test('rejects mismatched active workspace before fetching a snapshot', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...current, activeWorkspaceId: 'other' }));
  await assert.rejects(readRechargeWallet(apiUrl, token), { status: 409 });
  assert.equal(mock.mock.callCount(), 1);
});

test('handles timeouts without leaking credentials or upstream messages', async (t) => {
  t.mock.method(AbortSignal, 'timeout', () => AbortSignal.abort(new Error(token)));
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => init.signal?.throwIfAborted());
  await assert.rejects(readRechargeWallet(apiUrl, token), { status: 504, message: /^Unable to read the current workspace API wallet\.$/ });
});

test('preserves upstream error status and hides the response body', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(token, { status: 401 }));
  await assert.rejects(readRechargeWallet(apiUrl, token), { status: 401, message: /^Unable to read the current workspace API wallet\.$/ });
  assert.equal(mock.mock.callCount(), 1);
});

test('passes through AMR firstRechargeMaxUsd and manualRechargeCampaign when present and valid', async (t) => {
  const campaign = {
    startsAt: '2026-11-21T10:05:33.000Z',
    endsBefore: '2027-12-04T16:00:00.000Z',
  };
  const promoSnapshot = {
    ...snapshot,
    firstRechargeMaxUsd: 3001,
    manualRechargeCampaign: campaign,
  };
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.endsWith('/current') ? current : promoSnapshot));

  assert.deepEqual(await readRechargeWallet(apiUrl, token), {
    workspaceId: current.workspaceId,
    workspaceName: current.workspaceName,
    balanceCents: 101,
    canRecharge: true,
    firstTopUp: true,
    firstRechargeMaxUsd: 3001,
    repeatCampaign: campaign,
  });
});

test('omits firstTopUp when user cannot recharge and degrades safely on malformed optional promo fields', async (t) => {
  const noPermSnapshot = {
    ...snapshot,
    permissions: { canRecharge: false },
    firstRechargeMaxUsd: 3001,
  };
  let mock = t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.endsWith('/current') ? current : noPermSnapshot));
  const noPermWallet = await readRechargeWallet(apiUrl, token);
  assert.equal(noPermWallet.canRecharge, false);
  assert.equal('firstTopUp' in noPermWallet, false);
  mock.mock.restore();

  const malformedPromoSnapshot = {
    ...snapshot,
    firstRechargeMaxUsd: 'not-a-number',
    manualRechargeCampaign: { startsAt: 'invalid-date' },
  };
  mock = t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.endsWith('/current') ? current : malformedPromoSnapshot));
  const safeWallet = await readRechargeWallet(apiUrl, token);
  assert.equal(safeWallet.balanceCents, 101);
  assert.equal(safeWallet.canRecharge, true);
  assert.equal('firstTopUp' in safeWallet, false);
  assert.equal('repeatCampaign' in safeWallet, false);
  mock.mock.restore();
});

test('Pricing uses the parsed wallet eligibility for first, active repeat and unknown', async t => {
  const now = Date.UTC(2026, 10, 1);
  t.mock.method(Date, 'now', () => now);
  const campaign = { startsAt: new Date(now).toISOString(), endsBefore: new Date(now + 1000).toISOString() };
  let promo: Record<string, unknown> = {};
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(url.endsWith('/current') ? current : { ...snapshot, ...promo }));
  async function kind(fields: Record<string, unknown>) {
    promo = fields;
    return pricingContext(true, await readRechargeWallet(apiUrl, token)).recharge_kind;
  }
  assert.equal(await kind({ firstRechargeMaxUsd: 3000, manualRechargeCampaign: campaign }), 'first');
  assert.equal(await kind({ manualRechargeCampaign: campaign }), 'repeat');
  assert.equal(await kind({}), 'unknown');
  assert.equal(await kind({ manualRechargeCampaign: { ...campaign, endsBefore: campaign.startsAt } }), 'unknown');
  assert.equal(await kind({ manualRechargeCampaign: campaign, permissions: { canRecharge: false } }), 'unknown');
});
