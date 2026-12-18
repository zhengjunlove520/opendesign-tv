import net from 'node:net';

async function tryBindPort(port: number, host: string): Promise<boolean> {
  return await new Promise<boolean>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
        resolve(false);
        return;
      }
      reject(err);
    });
    server.listen(port, host, () => {
      server.close(err => (err ? reject(err) : resolve(true)));
    });
  });
}

export async function resolvePreferredPort(
  host: string,
  preferredPort: number,
): Promise<{ port: number; usedPreferred: boolean }> {
  if (Number.isInteger(preferredPort) && preferredPort > 0 && preferredPort <= 65535) {
    const available = await tryBindPort(preferredPort, host);
    if (available) {
      return { port: preferredPort, usedPreferred: true };
    }
  }
  const fallback = await findFreePort(host);
  return { port: fallback, usedPreferred: false };
}

export async function findFreePort(host = '127.0.0.1'): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, host, () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not bind an ephemeral localhost port')));
        return;
      }
      const { port } = address;
      server.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}
