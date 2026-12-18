import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function localCertificates(t: TestContext) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), 'opentv-ca-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const openssl = (...args: string[]) => run('openssl', args, { cwd });
  await openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=Test root', '-keyout', 'root.key', '-out', 'root.pem');
  await openssl('req', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost',
    '-keyout', 'server.key', '-out', 'server.csr');
  await writeFile(path.join(cwd, 'extensions'), 'subjectAltName=IP:127.0.0.1,DNS:api.example.invalid\n');
  await openssl('x509', '-req', '-in', 'server.csr', '-CA', 'root.pem', '-CAkey', 'root.key',
    '-CAcreateserial', '-days', '1', '-extfile', 'extensions', '-out', 'server.pem');
  const root = path.join(cwd, 'root.pem');
  const system = path.join(cwd, 'system.pem');
  await openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=Other system CA', '-keyout', 'system.key', '-out', system);
  return { cwd, root, system };
}

export function tunnelProxy(port: number, tunnels: string[]) {
  return http.createServer().on('connect', (req, socket) => {
    tunnels.push(req.url!);
    const upstream = connect(port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.pipe(upstream).pipe(socket);
    });
    socket.on('close', () => upstream.destroy());
  });
}
