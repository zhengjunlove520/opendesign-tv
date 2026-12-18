import assert from 'node:assert/strict';
import type { TestBrowser } from './browser.ts';

type Row = {
  type: string;
  event?: string;
  identity?: { user_id?: string | null };
  context?: { sdk?: { name?: string } };
};

// A fresh identity binding on the real Lens/Tracert path, without credentials.
export async function checkBrowserIdentity(
  browser: TestBrowser, url: string, collector: { events: Row[]; reset(): void },
  wait: (predicate: () => boolean, timeout: number) => Promise<void>,
) {
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/account/status') {
        return request.respond({
          contentType: 'application/json',
          body: JSON.stringify({ account: { signedIn: true, mode: 'hybrid', userId: 'test-user' } }),
        });
      }
      return request.continue();
    });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    const rows = () => collector.events.filter(e => e.context?.sdk?.name === 'tracert-browser');
    await wait(() => rows().some(e => e.event === 'page_view'), 10_000);
    await page.evaluate(() => history.pushState({}, '', '/projects'));
    await wait(() => rows().some(e => e.type === 'capture' && e.identity?.user_id === 'test-user'), 10_000);
    assert.deepEqual(rows().filter(e => !e.event?.trim()).map(e => e.type), []);
  } finally {
    await context.close();
    collector.reset();
  }
}
