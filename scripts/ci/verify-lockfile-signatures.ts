// Checks every locked npm tarball against the registry's signed metadata.
// Unlike `npm audit signatures`, this reads the lockfile rather than the
// installed tree, so platform-specific optional packages are covered on any
// runner, and it requires the locked integrity to equal the signed integrity.
import { createPublicKey, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:https';

export const REGISTRY = 'https://registry.npmjs.org/';

interface LockedPackage {
  name?: string;
  version?: string;
  resolved?: string;
  integrity?: string;
  link?: boolean;
  inBundle?: boolean;
}

export interface RegistryKey {
  keyid: string;
  key: string;
}

export interface RegistryVersion {
  name: string;
  version: string;
  dist: { tarball: string; integrity?: string; signatures?: { keyid: string; sig: string }[] };
}

export interface LockedTarball {
  name: string;
  version: string;
  resolved: string;
  integrity: string;
  where: string;
}

// Returns one entry per name@version, or throws for sources that cannot be verified.
export function lockedTarballs(lock: { packages: Record<string, LockedPackage> }, label: string) {
  const seen = new Map<string, LockedTarball>();
  for (const [path, pkg] of Object.entries(lock.packages)) {
    // The project itself, workspace links and bundled files are covered by their parent.
    if (!path || pkg.link || (pkg.inBundle && !pkg.resolved)) continue;
    const where = `${label}: ${path}`;
    const name = pkg.name ?? path.split('node_modules/').at(-1)!;
    if (!pkg.version || !pkg.resolved || !pkg.integrity) throw new Error(`Unverifiable lock entry ${where}`);
    if (!pkg.resolved.startsWith(REGISTRY)) throw new Error(`Non-registry source for ${where}`);
    if (!pkg.integrity.startsWith('sha512-')) throw new Error(`Weak integrity for ${where}`);
    const id = name + '@' + pkg.version;
    const previous = seen.get(id);
    if (previous && previous.integrity !== pkg.integrity) throw new Error(`Conflicting integrity for ${id}`);
    if (!previous) seen.set(id, { name, version: pkg.version, resolved: pkg.resolved, integrity: pkg.integrity, where });
  }
  return [...seen.values()];
}

export function checkTarball(locked: LockedTarball, meta: RegistryVersion, keys: RegistryKey[]) {
  const { name, version, where } = locked;
  if (meta.name !== name || meta.version !== version) throw new Error(`Registry returned another package for ${where}`);
  if (meta.dist.tarball !== locked.resolved) throw new Error(`Tarball URL differs from the registry for ${where}`);
  if (meta.dist.integrity !== locked.integrity) throw new Error(`Locked integrity differs from the registry for ${where}`);
  const message = `${name}@${version}:${meta.dist.integrity}`;
  const signed = (meta.dist.signatures ?? []).some(({ keyid, sig }) => {
    const key = keys.find(candidate => candidate.keyid === keyid);
    return !!key && verify('sha256', Buffer.from(message),
      createPublicKey({ key: Buffer.from(key.key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(sig, 'base64'));
  });
  if (!signed) throw new Error(`Missing or invalid registry signature for ${where}`);
}

type Fetch = (url: string) => Promise<unknown>;

export interface RawResponse { status: number; body: string; retryAfter?: string }

function getOnce(url: string) {
  return new Promise<RawResponse>((resolve, reject) => {
    const request = get(url, { headers: { accept: 'application/json' }, timeout: 30_000 }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({
        status: response.statusCode ?? 0, body, retryAfter: response.headers['retry-after'] as string | undefined,
      }));
    });
    request.on('timeout', () => request.destroy(new Error(`GET ${url} timed out`)));
    request.on('error', reject);
  });
}

// Rate limits, timeouts, server errors and network failures are transient.
// Anything else, including a signature or integrity mismatch, fails at once.
const retryable = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;

export function createFetchJson({
  request = getOnce, sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
  attempts = 5, baseDelayMs = 1000, maxDelayMs = 16_000,
}: {
  request?: (url: string) => Promise<RawResponse>; sleep?: (ms: number) => Promise<void>;
  attempts?: number; baseDelayMs?: number; maxDelayMs?: number;
} = {}) {
  return async (url: string): Promise<unknown> => {
    let last = '';
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const result = await request(url).catch((error: Error) => ({ status: 0, body: error.message, retryAfter: undefined }));
      if (result.status === 200) return JSON.parse(result.body);
      last = result.status ? `HTTP ${result.status}` : result.body;
      if (!retryable(result.status)) throw new Error(`GET ${url} failed with ${last}`);
      if (attempt === attempts) break;
      const hinted = Number(result.retryAfter) * 1000;
      await sleep(Math.min(Number.isFinite(hinted) && hinted > 0 ? hinted : baseDelayMs * 2 ** (attempt - 1), maxDelayMs));
    }
    throw new Error(`GET ${url} failed after ${attempts} attempts (last: ${last})`);
  };
}

const fetchJson = createFetchJson();

export async function verifyLockfiles(paths: string[], get: Fetch = fetchJson, concurrency = 16) {
  const all = new Map<string, LockedTarball>();
  for (const path of paths) {
    for (const entry of lockedTarballs(JSON.parse(readFileSync(path, 'utf8')), path)) {
      const id = entry.name + '@' + entry.version;
      const previous = all.get(id);
      if (previous && previous.integrity !== entry.integrity) throw new Error(`Conflicting integrity for ${id}`);
      all.set(id, entry);
    }
  }
  const { keys } = await get(REGISTRY + '-/npm/v1/keys') as { keys: RegistryKey[] };
  const queue = [...all.values()];
  const failures: string[] = [];
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      try {
        const meta = await get(REGISTRY + entry.name.replace('/', '%2f') + '/' + encodeURIComponent(entry.version));
        checkTarball(entry, meta as RegistryVersion, keys);
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
  }));
  if (failures.length) throw new Error(failures.sort().join('\n'));
  return all.size;
}

if (import.meta.main) {
  const count = await verifyLockfiles(process.argv.slice(2));
  console.log(`${count} locked tarballs match signed registry metadata`);
}
