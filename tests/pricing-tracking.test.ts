import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../server/index.ts';
import { launchBrowser, resolveChromeBinary } from './helpers/browser.ts';
import { startMockCollector, waitForCondition } from './helpers/tracking-collector.ts';

const CHROME_PATH = resolveChromeBinary();

test('correlates Pricing actions with AMR dispatch without reporting payment or private data', async t => {
  if (!CHROME_PATH) return t.skip('Requires local Chrome');
  const webDistDir = path.resolve(import.meta.dirname, '../web/dist');
  if (!existsSync(path.join(webDistDir, 'index.html'))) return t.skip('Requires npm run build');
  const root = await mkdtemp(path.join(os.tmpdir(), 'opentv-pricing-tracking-'));
  const collector = await startMockCollector();
  t.after(() => collector.close());
  const handle = await createServer({
    host: '127.0.0.1', port: 0, projectsDir: path.join(root, 'projects'), configPath: path.join(root, 'config.json'),
    templatesPath: path.join(root, 'templates.json'), webDistDir, enableWatcher: false, writeRuntimeState: false,
    tracking: { spmA: 99, endpoint: collector.url, environment: 'test', flushIntervalMs: 50, batchSize: 1, forceAllowInTests: true },
  });
  t.after(async () => {
    await handle.close();
    await rm(root, { recursive: true, force: true });
  });
  const { url } = await handle.listen(0, '127.0.0.1');
  const browser = await launchBrowser(t, { executablePath: CHROME_PATH, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.setRequestInterception(true);
  let signedIn = true;
  let repeat = false;
  let rechargeStatus = 200;
  let balanceReads = 0;
  const loginIds: string[] = [];
  const pendingAccount = { signedIn: false, connectorInstalled: true, loginPending: true };
  const firstLogin = Promise.withResolvers<void>();
  page.on('request', req => {
    const target = new URL(req.url());
    const respond = (data: unknown) => req.respond({ contentType: 'application/json', body: JSON.stringify(data) });
    if (target.origin === new URL(collector.url).origin) return void req.continue();
    if (target.origin !== url && target.protocol !== 'data:') return void req.abort();
    if (target.pathname === '/api/account/status') return void respond({ account: signedIn
      ? { signedIn, workspaceId: 'private-id', accountScope: 'private-scope' }
      : loginIds.length >= 2 ? pendingAccount : { signedIn } });
    if (target.pathname === '/api/account/login') {
      loginIds.push(JSON.parse(req.postData()!).entryId);
      if (loginIds.length === 1) return void firstLogin.promise.then(() => req.respond({ status: 403 }));
      return void respond({ account: pendingAccount });
    }
    if (target.pathname === '/api/billing/balance') {
      balanceReads++;
      return void respond({
        workspaceId: 'private-id', workspaceName: 'private-name', balanceCents: 1200, canRecharge: true,
        ...(repeat ? { repeatCampaign: { startsAt: '2000-01-01T00:00:00Z', endsBefore: '2100-01-01T00:00:00Z' } }
          : { firstTopUp: true, firstRechargeMaxUsd: 3000 }),
      });
    }
    if (target.pathname === '/api/billing/recharge') {
      if (rechargeStatus === 200) return void respond({ intentId: 'private-intent' });
      return void req.respond({ status: rechargeStatus, contentType: 'application/json',
        body: JSON.stringify({ error: rechargeStatus === 409 ? 'workspace_changed' : 'private-failure', detail: 'private-data' }) });
    }
    if (target.pathname.startsWith('/api/pricing/')) return void req.respond({ status: 503 });
    void req.continue();
  });
  const events = (element: string) => collector.events.filter(e => e.properties?.area === 'pricing'
    && e.properties.element === element).map(e => e.properties!);
  const results = () => collector.events.filter(e => e.event === 'external_navigation_result').map(e => e.properties!);
  await page.goto(url + '/pricing?lang=en');
  await page.waitForSelector('.tv-title .tv-refresh');
  await page.waitForSelector('.tv-packs .tv-pay:not(:disabled)');
  await page.focus('.tv-packs .tv-info');
  await waitForCondition(() => events('model_info').length === 1);
  const videoTab = (await page.$$('.tv-categories [role="tab"]'))[1];
  await videoTab.click();
  await videoTab.click();
  await page.$eval('#tv-amount', input => (input as HTMLInputElement).select());
  await page.type('#tv-amount', '123');
  await page.evaluate(() => { window.open = () => null; });
  await page.keyboard.press('Enter');
  await waitForCondition(() => results().length === 1);
  assert.equal(results()[0].stage, 'popup');
  assert.equal(results()[0].request_sent, false);
  assert.equal(results()[0].entry_id, events('top_up')[0].entry_id);
  assert.equal(events('top_up')[0].amount_kind, 'custom');
  assert.equal(events('top_up')[0].recharge_kind, 'first');
  await page.evaluate(() => {
    window.open = () => ({
      close() {}, document: document.implementation.createHTMLDocument(),
      location: { href: 'about:blank', replace() {} },
    } as unknown as Window);
    const button = document.querySelector<HTMLButtonElement>('.tv-packs .tv-pay')!;
    button.click();
    button.click();
  });
  await waitForCondition(() => results().length === 2);
  assert.equal(results()[1].result, 'dispatched');
  assert.equal(results()[1].entry_id, events('top_up')[1].entry_id);
  assert.equal(events('top_up')[1].amount_kind, 'preset');
  assert.equal(events('top_up').length, 2);
  assert.deepEqual(events('custom_amount').map(e => e.amount_usd), [123]);
  assert.deepEqual(events('model_category').map(e => e.option_value), ['video']);
  assert.doesNotMatch(JSON.stringify([...results(), ...events('top_up')]), /private-|https?:|payment_success/);

  repeat = true;
  await page.click('.tv-refresh');
  await page.waitForSelector('.tv-tiers');
  const preset = '.tv-packs article:last-child .tv-pay';
  rechargeStatus = 409;
  const before = balanceReads;
  await page.click(preset);
  await waitForCondition(() => results().length === 3 && balanceReads > before && events('top_up').length === 3);
  assert.equal(events('top_up')[2].recharge_kind, 'repeat');
  assert.equal(events('top_up')[2].estimated_bonus_cents, 4000);
  assert.equal(results()[2].entry_id, events('top_up')[2].entry_id);
  assert.equal(results()[2].result, 'aborted');
  assert.equal(results()[2].stage, 'scope_changed');
  const cardError = '.tv-packs article:last-child [role="alert"]';
  await page.waitForSelector(cardError);
  assert.match(await page.$eval(cardError, el => el.textContent), /Workspace changed/);
  assert.equal(await page.$('.tv-warning, .otv-toast'), null);
  rechargeStatus = 503;
  await page.waitForSelector(preset + ':enabled');
  await page.click(preset);
  // The inline warning expires independently of the analytics batch.
  await page.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes('Top-up is temporarily unavailable'), {}, cardError);
  assert.equal(await page.$('.tv-warning, .otv-toast'), null);
  await waitForCondition(() => results().length === 4 && events('top_up').length === 4);
  assert.equal(results()[3].result, 'failed');
  assert.equal(results()[3].stage, 'request');
  assert.equal(results()[3].entry_id, events('top_up')[3].entry_id);
  assert.doesNotMatch(JSON.stringify(results()), /private-|workspace_changed/);

  signedIn = false;
  await page.reload();
  await page.waitForSelector('.tv-packs .tv-pay:not(:disabled)');
  const logins = () => collector.events.filter(e => e.properties?.element === 'signin_click');
  const doubleClick = () => page.$eval('.tv-packs .tv-pay', button => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await doubleClick();
  await waitForCondition(() => loginIds.length === 1 && logins().length === 1 && events('top_up').length === 5);
  assert.equal(events('top_up')[4].next_step, 'login');
  assert.equal(events('top_up')[4].entry_id, loginIds[0]);
  assert.equal(logins()[0].properties?.entry_id, loginIds[0]);
  firstLogin.resolve();
  await page.waitForSelector('.tv-packs article:first-child [role="alert"]');
  assert.equal(await page.$('.otv-toast, [data-testid="login-notice"]'), null);
  await doubleClick();
  await page.waitForSelector('[data-testid="login-notice"][data-state="pending"]');
  await doubleClick();
  await waitForCondition(() => logins().length === 2 && events('top_up').length === 6);
  assert.equal(await page.$('.tv-pay:enabled'), null);
  assert.equal(loginIds.length, 2);
  assert.notEqual(loginIds[0], loginIds[1]);
  assert.equal(events('top_up')[5].entry_id, loginIds[1]);
  assert.equal(logins()[1].properties?.entry_id, loginIds[1]);
  assert.equal(results().length, 4);
});
