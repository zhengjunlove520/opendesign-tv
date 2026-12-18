// OpenMotion v1 signing bodies. Only this offline/CI tool handles private keys.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { canonicalJsonBytes } from '../server/signed-config/canonical.ts';
import {
  envelopeSchema, maxConfigBytes, parseEd25519PublicKey, payloadSchema, verifyRevocations, verifySignedConfigEnvelope,
} from '../server/signed-config/verifier.ts';

const commands = new Map([
  ['keygen', 'private-out public-out spki-out passphrase-file'],
  ['issue-cert', 'root-key daily-pub key-id not-before not-after ttl-hours passphrase-file out'],
  ['sign-revocations', 'root-key revoked passphrase-file out'],
  ['sign', 'daily-key cert revocations payload channel sequence expires-at passphrase-file out'],
  ['verify', 'roots config channel min-sequence'],
]);
const slack = 5 * 60_000;
const iso = (time: number) => new Date(time).toISOString();
const spki = (key: KeyObject) => key.export({ format: 'der', type: 'spki' }).toString('base64');
const signature = (key: KeyObject, body: object) => sign(null, canonicalJsonBytes(body), key).toString('base64');

class UsageError extends Error {}

function run() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help') {
    console.log('See docs/runtime-config.md for required files and examples. Available options:');
    for (const [name, flags] of commands) console.log(name + ' --' + flags.split(' ').join(' --'));
    return;
  }
  const flags = commands.get(command);
  if (!flags) throw new UsageError('Unknown command. See --help.');
  const options = Object.fromEntries(flags.split(' ').map(name => [name, { type: 'string' as const }]));
  const { values } = parseArgs({ args, options });
  function required(name: string) {
    const value = values[name];
    if (!value) throw new UsageError('Missing --' + name);
    return value;
  }
  function json(name: string): unknown {
    const bytes = readFileSync(required(name));
    if (name === 'config' && bytes.length > maxConfigBytes) throw new UsageError('Config exceeds desktop size limit.');
    return JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(bytes));
  }
  function write(name: string, contents: string | Buffer) {
    writeFileSync(required(name), contents, { mode: 0o600, flag: 'wx' });
  }
  function output(data: object) {
    write('out', JSON.stringify(data, null, 2) + '\n');
  }
  function passphrase() {
    if (values['passphrase-file'] === undefined) return;
    const phrase = new TextDecoder('utf8', { fatal: true }).decode(readFileSync(required('passphrase-file'))).replace(/\r?\n$/, '');
    if (!phrase.trim() || /[\r\n\0]/.test(phrase)) throw new UsageError('Expected one non-empty passphrase line.');
    return phrase;
  }
  function privateKey(name: string) {
    const key = createPrivateKey({ key: readFileSync(required(name)), format: 'pem', passphrase: passphrase() });
    if (key.asymmetricKeyType !== 'ed25519') throw new UsageError('Expected Ed25519 private key.');
    return key;
  }
  function positive(name: string) {
    const raw = required(name);
    if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
      throw new UsageError('Expected positive safe integer for --' + name);
    }
    return Number(raw);
  }

  const now = Date.now();
  if (command === 'keygen') {
    const paths = ['private-out', 'public-out', 'spki-out'].map(name => resolve(required(name)));
    if (new Set(paths).size !== paths.length || paths.some(path => lstatSync(path, { throwIfNoEntry: false }))) {
      throw new UsageError('Choose three distinct, unused key output paths.');
    }
    const phrase = passphrase();
    const pair = generateKeyPairSync('ed25519');
    const pem = pair.privateKey.export({
      type: 'pkcs8', format: 'pem', ...(phrase && { cipher: 'aes-256-cbc', passphrase: phrase }),
    });
    // Keep exclusive creation and write the private key only after both public outputs succeed.
    write('public-out', pair.publicKey.export({ type: 'spki', format: 'pem' }));
    write('spki-out', spki(pair.publicKey) + '\n');
    write('private-out', pem);
    return;
  }

  const certSchema = envelopeSchema.shape.certificate;
  const revocationsSchema = envelopeSchema.shape.revocations.unwrap();
  if (command === 'issue-cert') {
    const pub = readFileSync(required('daily-pub'), 'utf8').trim();
    const publicKeySpkiBase64 = pub.startsWith('-----BEGIN PUBLIC KEY-----') ? spki(createPublicKey(pub)) : pub;
    parseEd25519PublicKey(publicKeySpkiBase64);
    const notBefore = values['not-before'] ?? iso(now - slack);
    if (values['not-after'] !== undefined && values['ttl-hours'] !== undefined) {
      throw new UsageError('Choose either --not-after or --ttl-hours.');
    }
    const hours = values['ttl-hours'] === undefined ? 72 : positive('ttl-hours');
    const notAfter = values['not-after'] ?? iso(Date.parse(notBefore) + hours * 3600_000);
    const body = certSchema.omit({ rootSignature: true }).parse({
      keyId: required('key-id'), publicKeySpkiBase64, notBefore, notAfter,
    });
    if (!(Date.parse(notAfter) > Date.parse(notBefore))) throw new UsageError('Invalid certificate window.');
    const root = privateKey('root-key');
    if (spki(createPublicKey(root)) === publicKeySpkiBase64) throw new UsageError('Use a separate daily key.');
    output({ ...body, rootSignature: signature(root, body) });
    return;
  }
  if (command === 'sign-revocations') {
    const revokedKeyIds = [...new Set(required('revoked').split(',').map(id => id.trim()))];
    const body = revocationsSchema.omit({ rootSignature: true }).parse({ issuedAt: iso(now - slack), revokedKeyIds });
    output({ ...body, rootSignature: signature(privateKey('root-key'), body) });
    return;
  }

  const channel = payloadSchema.shape.channel.parse(required('channel'));
  if (command === 'sign') {
    const raw = json('payload');
    const payload = payloadSchema.parse(raw);
    // The reader strips future fields at every level. Never silently sign typos.
    if (payload.channel !== channel || !isDeepStrictEqual(raw, payload)) {
      throw new UsageError('Unexpected payload fields or channel.');
    }
    const certificate = certSchema.parse(json('cert'));
    const revocations = values.revocations === undefined ? undefined : revocationsSchema.parse(json('revocations'));
    const daily = privateKey('daily-key');
    const start = Date.parse(certificate.notBefore);
    const expiresAt = envelopeSchema.shape.expiresAt.parse(values['expires-at']);
    if (spki(createPublicKey(daily)) !== certificate.publicKeySpkiBase64 ||
        !(start <= now && now < Date.parse(certificate.notAfter)) ||
        (expiresAt !== undefined && !(now < Date.parse(expiresAt))) ||
        (revocations && (revocations.revokedKeyIds.includes(certificate.keyId) || !(Date.parse(revocations.issuedAt) <= now)))) {
      throw new UsageError('Check daily key, validity window and revocations.');
    }
    const body = {
      formatVersion: 1, sequence: positive('sequence'), issuedAt: iso(Math.max(start, now - slack)), expiresAt, payload,
    };
    output({ ...body, certificate, revocations, signature: signature(daily, body) });
    return;
  }

  const roots = json('roots') as Record<string, unknown>;
  const pin = roots[channel];
  if (typeof pin !== 'string') throw new UsageError('Missing pinned root for channel.');
  const root = parseEd25519PublicKey(pin);
  const config = json('config');
  const revoked = new Set(verifyRevocations(config, root, now));
  const minimum = values['min-sequence'] === undefined ? 1 : positive('min-sequence');
  verifySignedConfigEnvelope(config, root, channel, now, revoked, minimum);
  console.log('Verified signed runtime configuration.');
}

try {
  run();
} catch (error) {
  // Native parser and crypto errors can quote file contents or arguments.
  console.error(error instanceof UsageError ? error.message : 'Operation failed. Check options, files and signatures.');
  process.exitCode = 1;
}
