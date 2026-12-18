// Keep the optional --shuffle seed separate from positional file filters.
export function installedTests(filters = [], env = process.env) {
  const shuffle = env.OPENTV_E2E_SHUFFLE === 'true' ? ['--shuffle'] : [];
  return ['node_modules/@playwright/test/cli.js', 'test', '-c', 'e2e/playwright.config.ts', ...filters, ...shuffle];
}
