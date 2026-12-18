import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBoundedResponse } from '../../server/projects/prism-templates.ts';
import roots from '../../desktop/config/runtime-config-roots.json' with { type: 'json' };
import {
  envelopeSchema, maxConfigBytes, parseEd25519PublicKey, payloadSchema, verifyRevocations, verifySignedConfigEnvelope, type Channel,
} from '../../server/signed-config/verifier.ts';
import { OPENTV_R2_PUBLIC_ORIGIN } from '../../shared/prism-templates.ts';
import { r2Store, type Store } from './r2.ts';

const objectKey = (channel: Channel) => 'opentv/desktop/config/' + channel + '.json';

export async function nextSequence(channel: Channel, pin: string | null, dir: string, fetcher = fetch) {
  if (!pin) throw new Error('Missing pinned runtime config root for ' + channel);
  const root = parseEd25519PublicKey(pin);
  const response = await fetcher(OPENTV_R2_PUBLIC_ORIGIN + '/' + objectKey(channel), {
    redirect: 'error', cache: 'no-cache', signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 404) return 1;
  if (response.status !== 200) throw new Error('Cannot resolve live sequence (HTTP ' + response.status + ')');
  const bytes = await readBoundedResponse(response, maxConfigBytes);
  const live = envelopeSchema.parse(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes)));
  // An expired config still establishes the sequence floor. Authenticate the
  // historical signature at issuance, even if the old key has since been revoked.
  const issued = Date.parse(live.issuedAt);
  if (!(issued <= Date.now())) throw new Error('Future live config');
  verifySignedConfigEnvelope(live, root, channel, issued, new Set(), 1);
  verifyRevocations(live, root, Date.now());
  if (!Number.isSafeInteger(live.sequence + 1)) throw new Error('Sequence exhausted');
  writeFileSync(join(dir, 'live.json'), bytes);
  return live.sequence + 1;
}

export function publishConfig(channel: Channel, pin: string | null, dir: string, store: Pick<Store, 'get' | 'put'>) {
  if (!pin) throw new Error('Missing pinned runtime config root for ' + channel);
  const root = parseEd25519PublicKey(pin);
  const key = objectKey(channel);
  const path = join(dir, channel + '.json');
  const bytes = readFileSync(path);
  if (bytes.length > maxConfigBytes) throw new Error('Config exceeds desktop size limit');
  const raw = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
  const now = Date.now();
  const revoked = new Set(verifyRevocations(raw, root, now));
  const { envelope: candidate } = verifySignedConfigEnvelope(raw, root, channel, now, revoked, 1);
  const previous = join(dir, 'previous.json');
  const etag = store.get(key, previous);
  if (etag) {
    const snapshot = join(dir, 'live.json');
    const live = existsSync(snapshot) ? readFileSync(snapshot) : undefined;
    if (!live?.equals(readFileSync(previous))) throw new Error('Public and R2 configs differ. Retry after propagation.');
    const old = envelopeSchema.parse(JSON.parse(live.toString('utf8')));
    if (candidate.sequence !== old.sequence + 1) throw new Error('Unexpected next sequence');
    if (old.revocations?.revokedKeyIds.some(id => !revoked.has(id))) {
      throw new Error('Preserve all previously revoked key IDs');
    }
  } else if (candidate.sequence !== 1) {
    throw new Error('Existing R2 config disappeared');
  }
  // Conditional PUT also protects the interval between the origin read and write.
  store.put(key, path, etag, { contentType: 'application/json', cacheControl: 'no-cache' });
}

if (import.meta.main) {
  const { CHANNEL, RUNNER_TEMP, BUCKET, ENDPOINT, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = process.env;
  const channel = payloadSchema.shape.channel.parse(CHANNEL);
  if (!RUNNER_TEMP) throw new Error('Missing runner temp directory');
  if (process.argv[2] === 'next') {
    console.log(await nextSequence(channel, roots[channel], RUNNER_TEMP));
  } else if (process.argv[2] === 'publish') {
    if (BUCKET !== 'open-design-releases' || !ENDPOINT || !/^https:\/\/[a-z0-9.-]+\.r2\.cloudflarestorage\.com\/?$/.test(ENDPOINT) ||
        !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) throw new Error('Expected release R2 credentials and endpoint');
    publishConfig(channel, roots[channel], RUNNER_TEMP, r2Store(BUCKET, ENDPOINT));
  } else {
    throw new Error('Expected next or publish');
  }
}
