import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { launchBrowser } from './helpers/browser.ts';
import { createServer as createStudio } from '../server/index.ts';

const SIGNED_IN_ACCOUNT = {
  account: {
    signedIn: true,
    connectorInstalled: true,
    email: 'amy@nexu.io',
    displayName: 'Amy Shang',
    billing: {
      planTier: 'go',
      planStatus: 'active',
      balanceUsd: 386.4114,
      workspaceId: 'ws_nexu_team',
      workspaceName: 'nexu',
      workspaceType: 'team',
    },
    workspace: {
      workspaceId: 'ws_nexu_team',
      workspaceName: 'nexu',
      workspaceType: 'team',
    },
  },
};

const SIGNED_OUT_ACCOUNT = {
  account: {
    signedIn: false,
    connectorInstalled: true,
  },
};

test('OPEND-7331: sidebar account card uses a single non-overlapping menu trigger across themes, auth states, and viewports', async (t) => {
  const executablePath =
    process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (!existsSync(executablePath) || !existsSync('web/dist/index.html')) {
    return t.skip('Requires npm run build and local Chrome');
  }

  const tmpHome = await mkdtemp(path.join(os.tmpdir(), 'opentv-7331-test-'));
  const studio = await createStudio({
    projectsDir: path.join(tmpHome, 'projects'),
    configPath: path.join(tmpHome, 'config.json'),
    templatesPath: path.join(tmpHome, 'templates.json'),
    enableWatcher: false,
    writeRuntimeState: false,
    tracking: { spmA: null },
  });
  const browser = await launchBrowser(t, {
    executablePath,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-gpu'],
  });

  t.after(async () => {
    await browser.close().catch(() => {});
    await studio.close().catch(() => {});
    await rm(tmpHome, { recursive: true, force: true }).catch(() => {});
  });

  const { url } = await studio.listen(0, '127.0.0.1');

  const scenarios: Array<{
    name: string;
    signedIn: boolean;
    theme: 'dark' | 'light';
    viewport: { width: number; height: number };
  }> = [
    { name: 'signed-in-dark-desktop', signedIn: true, theme: 'dark', viewport: { width: 1440, height: 900 } },
    { name: 'signed-in-light-desktop', signedIn: true, theme: 'light', viewport: { width: 1440, height: 900 } },
    { name: 'signed-out-dark-desktop', signedIn: false, theme: 'dark', viewport: { width: 1440, height: 900 } },
    { name: 'signed-out-light-desktop', signedIn: false, theme: 'light', viewport: { width: 1440, height: 900 } },
    { name: 'signed-in-narrow-sidebar', signedIn: true, theme: 'dark', viewport: { width: 1007, height: 706 } },
    { name: 'signed-in-dark-compact', signedIn: true, theme: 'dark', viewport: { width: 680, height: 800 } },
  ];

  for (const scenario of scenarios) {
    const page = await browser.newPage();
    page.setDefaultTimeout(10_000);
    await page.setViewport(scenario.viewport);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const reqUrl = new URL(req.url());
      if (reqUrl.pathname === '/api/account/status') {
        return req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(scenario.signedIn ? SIGNED_IN_ACCOUNT : SIGNED_OUT_ACCOUNT),
        });
      }
      return req.continue();
    });

    await page.goto(`${url}?theme=${scenario.theme}&lang=en`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="sidebar-user-btn"]', { visible: true });
    if (scenario.signedIn) {
      await page.waitForFunction(() =>
        document.querySelector('[data-testid="sidebar-user-btn"]')?.textContent?.includes('Amy Shang'),
      );
    } else {
      await page.waitForSelector('[data-testid="sidebar-quick-signin-btn"]', { visible: true });
    }
    await page.waitForFunction(
      (expectedTheme) => document.documentElement.getAttribute('data-theme') === expectedTheme,
      {},
      scenario.theme,
    );

    // 1. Structural validity and DOM boundary assertions (no nested or overlapping interactive elements)
    const audit = await page.evaluate(() => {
      const account = document.querySelector<HTMLElement>('.otv-sidebar-account')!;
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-user-btn"]')!;
      const usage = document.querySelector<HTMLElement>('[data-testid="account-usage"]')!;
      const avatar = btn.querySelector<HTMLElement>('.otv-sidebar-avatar')!;
      const name = btn.querySelector<HTMLElement>('.otv-sidebar-name')!;
      const plan = btn.querySelector<HTMLElement>('.otv-sidebar-plan');

      const interactiveInCard = Array.from(
        account.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"]'),
      );
      const nestedInteractiveInBtn = Array.from(
        btn.querySelectorAll('a, button, input, select, textarea, [tabindex], [role="button"], [role="link"]'),
      );

      const accRect = account.getBoundingClientRect();
      const btnRect = btn.getBoundingClientRect();
      const usageRect = usage.getBoundingClientRect();
      const avatarRect = avatar.getBoundingClientRect();
      const nameRect = name.getBoundingClientRect();
      const planRect = plan?.getBoundingClientRect() ?? null;

      const hitInteractive = (x: number, y: number) => {
        const top = document.elementFromPoint(x, y) as HTMLElement | null;
        return top?.closest('a, button')?.getAttribute('data-testid') ?? null;
      };

      const points = {
        avatarCenter: { x: avatarRect.left + avatarRect.width / 2, y: avatarRect.top + avatarRect.height / 2 },
        cardCenter: { x: accRect.left + accRect.width / 2, y: accRect.top + accRect.height / 2 },
        nameCenter: { x: nameRect.left + nameRect.width / 2, y: nameRect.top + nameRect.height / 2 },
        usageCenter: { x: usageRect.left + usageRect.width / 2, y: usageRect.top + usageRect.height / 2 },
        lowerCenter: { x: accRect.left + accRect.width * 0.55, y: accRect.top + accRect.height * 0.75 },
      };

      return {
        interactiveCount: interactiveInCard.length,
        singleInteractiveIsUserBtn: interactiveInCard.length === 1 && interactiveInCard[0] === btn,
        nestedInteractiveCount: nestedInteractiveInBtn.length,
        usageTag: usage.tagName,
        usageFitsOneLine: usageRect.height <= parseFloat(getComputedStyle(usage).lineHeight) + 1
          && usage.scrollWidth <= usage.clientWidth + 1,
        usageInsideBtn: btn.contains(usage),
        usageWithinBtnBounds:
          usageRect.left >= btnRect.left - 0.5 &&
          usageRect.right <= btnRect.right + 0.5 &&
          usageRect.top >= btnRect.top - 0.5 &&
          usageRect.bottom <= btnRect.bottom + 0.5,
        nameAlignedWithUsage: Math.abs(nameRect.left - usageRect.left) <= 1,
        identityAboveUsage:
          nameRect.bottom <= usageRect.top + 0.5 &&
          (!planRect || planRect.bottom <= usageRect.top + 0.5),
        avatarRightBeforeText: avatarRect.right < nameRect.left && avatarRect.right < usageRect.left,
        btnMatchesCard:
          Math.abs(btnRect.left - accRect.left) <= 0.5 &&
          Math.abs(btnRect.right - accRect.right) <= 0.5 &&
          Math.abs(btnRect.top - accRect.top) <= 0.5 &&
          Math.abs(btnRect.bottom - accRect.bottom) <= 0.5,
        hitTargets: {
          avatarCenter: hitInteractive(points.avatarCenter.x, points.avatarCenter.y),
          cardCenter: hitInteractive(points.cardCenter.x, points.cardCenter.y),
          nameCenter: hitInteractive(points.nameCenter.x, points.nameCenter.y),
          usageCenter: hitInteractive(points.usageCenter.x, points.usageCenter.y),
          lowerCenter: hitInteractive(points.lowerCenter.x, points.lowerCenter.y),
        },
        points,
      };
    });

    assert.equal(audit.interactiveCount, 1, `${scenario.name}: expected 1 interactive element in account card`);
    assert.equal(audit.singleInteractiveIsUserBtn, true, `${scenario.name}: sole interactive must be sidebar-user-btn`);
    assert.equal(audit.nestedInteractiveCount, 0, `${scenario.name}: button must have 0 nested interactive descendants`);
    assert.equal(audit.usageTag, 'SPAN', `${scenario.name}: account-usage must be a non-interactive SPAN`);
    assert.equal(audit.usageInsideBtn, true, `${scenario.name}: account-usage must live inside sidebar-user-btn`);
    assert.equal(audit.usageFitsOneLine, true, `${scenario.name}: keep the balance on one line without clipping its amount`);
    assert.equal(audit.usageWithinBtnBounds, true, `${scenario.name}: account-usage must not overflow button bounds`);
    assert.equal(audit.nameAlignedWithUsage, true, `${scenario.name}: name and usage must share column alignment`);
    assert.equal(audit.identityAboveUsage, true, `${scenario.name}: name/plan row must stay above usage row`);
    assert.equal(audit.avatarRightBeforeText, true, `${scenario.name}: avatar must not overlap text column`);
    assert.equal(audit.btnMatchesCard, true, `${scenario.name}: trigger button must cover entire account card`);
    assert.deepEqual(
      audit.hitTargets,
      {
        avatarCenter: 'sidebar-user-btn',
        cardCenter: 'sidebar-user-btn',
        nameCenter: 'sidebar-user-btn',
        usageCenter: 'sidebar-user-btn',
        lowerCenter: 'sidebar-user-btn',
      },
      `${scenario.name}: all hit points must target sidebar-user-btn`,
    );

    if (scenario.signedIn) {
      const label = '[data-testid="account-usage"] > span';
      const tip = '.otv-icon-tooltip:popover-open';
      await page.evaluate(() => document.fonts.ready);
      const clipped = await page.$eval(label, el => el.scrollWidth > el.clientWidth);
      assert.equal(clipped, scenario.viewport.width <= 1024, scenario.name);
      if (clipped) {
        await page.hover(label);
        await page.waitForSelector(tip, { visible: true, timeout: 3000 });
        assert.equal(await page.$eval(tip, el => el.textContent), 'Cloud Balance $386.4114');
        await page.keyboard.press('Escape');
        assert.equal(await page.$(tip), null);
      }
      await page.focus('[data-testid="nav-pricing"]');
      await page.keyboard.press('Tab');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(!!(await page.$(tip)), clipped, scenario.name);
      await page.keyboard.press('Escape');
    }

    // 2. Real mouse clicks on card center, balance text, and avatar all toggle the account popover without navigating
    for (const key of ['cardCenter', 'usageCenter', 'lowerCenter', 'avatarCenter'] as const) {
      const pt = audit.points[key];
      await page.mouse.click(pt.x, pt.y);
      await page.waitForSelector('.otv-user-popover', { visible: true });
      assert.equal(
        await page.evaluate(() => window.location.pathname),
        '/',
        `${scenario.name}: clicking ${key} must not navigate away from home`,
      );
      await page.keyboard.press('Escape');
      await page.waitForSelector('.otv-user-popover', { hidden: true });
    }

    // 3. Keyboard accessibility: focus + Enter toggles account popover
    await page.focus('[data-testid="sidebar-user-btn"]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.otv-user-popover', { visible: true });
    if (scenario.signedIn) {
      assert.equal(await page.$eval('[data-testid="account-cloud-balance"]', el => el.textContent), '$386.4114');
      assert.equal(await page.$eval('[data-testid="account-api-balance"]', el => el.textContent), '—');
    } else {
      assert.equal(await page.$('.otv-user-balances'), null);
    }
    await page.keyboard.press('Escape');
    await page.waitForSelector('.otv-user-popover', { hidden: true });

    // The balance stays in the account trigger, without a separate Usage link.
    assert.equal(await page.$('[data-testid="nav-usage"]'), null);
    assert.equal(await page.$('.otv-sidebar-footer a[href="/usage"]'), null);

    await page.close();
  }
});
