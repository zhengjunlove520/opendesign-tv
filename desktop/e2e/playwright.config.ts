import { defineConfig } from '@playwright/test';
import { resolve } from 'node:path';

const reports = resolve(process.env.OPENTV_E2E_REPORTS || '../.e2e-artifacts/desktop');

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.mjs',
  workers: 1, // The installed executable and OS single-instance lock are shared.
  forbidOnly: true,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  retryStrategy: 'deferred',
  retries: [{ count: 1, condition: /firstWindow: Timeout|ECONNRESET|electron\.launch: Timeout/ }],
  use: { trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  outputDir: resolve(reports, 'results'),
  reporter: [
    ['list'],
    ['junit', { outputFile: resolve(reports, 'junit.xml') }],
    ['html', { outputFolder: resolve(reports, 'html'), open: 'never' }],
  ],
});
