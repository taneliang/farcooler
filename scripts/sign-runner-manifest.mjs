// Sign a runner manifest in OpenSSH's SSHSIG format, without Swift, so a Linux
// job can do it. Byte-for-byte the same signature scheme as
// sign-mac-runner-manifest.swift: same key, same namespace, same envelope.
// Usage: printf '%s' "$CANARY_SPARKLE_KEY" | node sign-runner-manifest.mjs MANIFEST EXPECTED_PUBLIC_KEY
import crypto from 'node:crypto';
import fs from 'node:fs';

function field(data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, data]);
}

function fail() {
  process.stderr.write('Cannot sign the runner manifest. Check the manifest and the canary key pair.\n');
  process.exit(1);
}

const [manifestPath, expected] = process.argv.slice(2);
const seed = Buffer.from(fs.readFileSync(0, 'utf8').trim(), 'base64');
if (!manifestPath || !expected || seed.length !== 32) fail();

const key = crypto.createPrivateKey({
  key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
  format: 'der',
  type: 'pkcs8',
});
const publicKey = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' }).subarray(-32);
if (publicKey.toString('base64') !== expected) fail();

const manifest = fs.readFileSync(manifestPath);
const magic = Buffer.from('SSHSIG');
const namespace = field(Buffer.from('runner@farcooler.com'));
const reserved = field(Buffer.alloc(0));
const hash = field(Buffer.from('sha512'));
const algorithm = field(Buffer.from('ssh-ed25519'));
const digest = crypto.createHash('sha512').update(manifest).digest();
const signed = Buffer.concat([magic, namespace, reserved, hash, field(digest)]);
const signature = crypto.sign(null, signed, key);
const envelope = Buffer.concat([
  magic, Buffer.from([0, 0, 0, 1]),
  field(Buffer.concat([algorithm, field(publicKey)])),
  namespace, reserved, hash,
  field(Buffer.concat([algorithm, field(signature)])),
]);

process.stdout.write(manifest);
process.stdout.write('-----BEGIN SSH SIGNATURE-----\n');
process.stdout.write(envelope.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n?$/, '\n'));
process.stdout.write('-----END SSH SIGNATURE-----\n');
