import type { Page } from 'puppeteer-core';

export async function answerAppConfirmation(page: Page, action: 'confirm' | 'cancel') {
  const popup = '[data-testid="app-confirmation"]';
  await page.waitForSelector(popup, { visible: true });
  const message = await page.$eval(popup + ' .otv-confirm-description', el => el.textContent ?? '');
  await page.locator(`[data-testid="app-confirmation-${action}"]`).click();
  await page.waitForSelector(popup, { hidden: true });
  return message;
}

export async function dismissUnload(page: Page, action: () => Promise<unknown>) {
  const dismissed = Promise.withResolvers<string>();
  const timer = setTimeout(() => dismissed.reject(new Error('Missing unload prompt')), 5000);
  page.once('dialog', dialog => {
    void dialog.dismiss().then(() => dismissed.resolve(dialog.type()), dismissed.reject);
  });
  try {
    const [, type] = await Promise.all([action(), dismissed.promise]);
    return type;
  } finally {
    clearTimeout(timer);
  }
}
