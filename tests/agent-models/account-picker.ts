import assert from 'node:assert/strict';
import type { Page } from 'puppeteer-core';
import { apiUrl } from '../../web/src/api/transport.ts';

export async function pickAndSaveAccountModel(page: Page, option: string, modelId: string) {
  // The picker updates optimistically. Keep the fixture alive until the
  // corresponding settings write has finished, including its atomic rename.
  const [saved] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith(apiUrl('/settings')) &&
      response.request().method() === 'PATCH' &&
      JSON.parse(response.request().postData() ?? '{}').defaultAgent?.modelId === modelId),
    page.click(option),
  ]);
  assert.ok(saved.ok(), `Saving the model choice returned ${saved.status()}`);
  await page.waitForSelector(`[data-testid="home-agent-picker"][data-value="${modelId}"]`);
}
