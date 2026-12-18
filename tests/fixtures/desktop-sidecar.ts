import { createServer } from '../../server/index.ts';
import { DesktopAccount, desktopAccountDir } from '../../server/providers/desktop-account.ts';
import { desktopSecrets } from '../../server/providers/desktop-secrets.ts';

// This child only sees synthetic data and has no external HTTP access.
globalThis.fetch = async () => Response.json({ items: [] });
const ipv6 = process.argv.includes('--ipv6');
const server = await createServer({ enableWatcher: false, writeRuntimeState: !ipv6 });
const { url, port } = await server.listen(0, ipv6 ? '::1' : '127.0.0.1');
process.on('message', async command => {
  if (command === 'login') {
    await new DesktopAccount(desktopAccountDir(), desktopSecrets!).save({
      controlKey: 'fixture-control', runtimeKey: 'fixture-runtime', user: { id: 'fixture-user' },
    });
    process.send!('signed-in');
  }
  if (command === 'close') {
    await server.close();
    process.disconnect();
  }
});
process.send!({ url, port });
