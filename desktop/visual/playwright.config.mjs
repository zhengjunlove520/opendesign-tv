import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.mjs',
  snapshotPathTemplate: '{testDir}/baselines/{arg}{ext}',
  outputDir: '../../.e2e-artifacts/visual',
  forbidOnly: true,
  workers: 1,
  updateSnapshots: 'none',
  use: {
    viewport: { width: 1280, height: 800 },
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  },
  expect: {
    toHaveScreenshot: { animations: 'disabled', maxDiffPixelRatio: 0.001, threshold: 0.15 },
  },
});
