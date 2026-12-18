import assert from 'node:assert/strict';
import { it } from 'node:test';
import { BRAND } from '../shared/brand.ts';
import { setupMcpHost } from '../server/mcp/hosts.ts';

it('the MCP credential reconnect prompt follows the display name without changing the recovery steps', async t => {
  const prompt = (name: string) =>
    `Open ${name} with the same profile and reconnect this MCP client to use protected credentials. Check task state before retrying. For independent use, set a separate OPENTV_CONFIG_PATH.`;
  const current = await import('../mcp/desktop-bridge.ts');
  assert.equal(current.desktopRequired, prompt(BRAND.displayName));
  t.mock.property(BRAND, 'displayName', 'Example Studio');
  // The bridge constructs the prompt at module initialization.
  const renamed = await import(new URL('../mcp/desktop-bridge.ts?renamed', import.meta.url).href);
  assert.equal(renamed.desktopRequired, prompt('Example Studio'));
});

it('App Translocation names the actual macOS bundle even when the display name differs', async t => {
  t.mock.property(BRAND, 'displayName', 'Example Studio');
  await assert.rejects(
    setupMcpHost({ host: 'codex', platform: 'darwin', env: { OPENTV_APP_TRANSLOCATED: '1' } }),
    {
      code: 'MCP_APP_TRANSLOCATED',
      message: `Example Studio is running from a temporary macOS App Translocation folder. Move ${BRAND.internal.macBundleBaseName}.app to /Applications and relaunch before connecting local Agents.`,
    },
  );
});
