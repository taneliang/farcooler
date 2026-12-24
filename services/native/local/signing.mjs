// Signed over-the-air updates (ov-2007). A release is signed where the
// owner's key lives, never on the host that serves it: local/sign.mjs writes
// the platform's manifest as the exact bytes the app will receive, with the
// `expo-signature` value over them, into the update's directory. The host
// (local/server.mjs, or the production one) only reads those two files back.
//
// The app pins the certificate (app.json `updates.codeSigningCertificate`)
// and expo-updates checks every manifest against it before it downloads
// anything; the manifest carries each asset's SHA-256, which expo-updates
// checks in turn, so the one signature covers the bundle and its assets.
// `verifyManifest` is that check written out in Node, held to expo-updates'
// rules, so a test can show what the app refuses without a device.

import { X509Certificate, createHash, sign, verify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { storePath } from './protocol.mjs'

export const ALG = 'rsa-v1_5-sha256'
export const KEYID = 'main'
/// The keyid expo-updates takes a signature that names none to have.
const DEFAULT_KEYID = 'root'
const CODE_SIGNING_EKU = '1.3.6.1.5.5.7.3.3'

const b64url = buf => Buffer.from(buf).toString('base64url')
const sha256 = buf => createHash('sha256').update(buf).digest()

const TYPES = { '.hbc': 'application/javascript', '.bundle': 'application/javascript', '.js': 'application/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.ttf': 'font/ttf', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json' }

/// The manifest expo-updates reads for the update exported to `root`, its
/// asset URLs under `origin` (the host's public address, fixed at signing
/// because the signature covers them); null when it has no `platform` build.
/// `commit`, when given, says inside what is signed which commit it came from.
export function buildManifest(root, platform, runtime, origin, commit) {
  const metadata = JSON.parse(readFileSync(join(root, 'metadata.json'), 'utf8'))
  const files = metadata.fileMetadata?.[platform]
  if (!files) return null
  const id = root.split('/').filter(Boolean).at(-1)
  const asset = (path, ext) => {
    const bytes = readFileSync(join(root, path))
    return {
      hash: b64url(sha256(bytes)),
      key: createHash('md5').update(bytes).digest('hex'),
      fileExtension: `.${ext}`,
      contentType: TYPES[`.${ext}`] ?? 'application/octet-stream',
      url: `${origin}${storePath(runtime, id)}${path}`,
    }
  }
  const launch = asset(files.bundle, 'bundle')
  launch.contentType = 'application/javascript'
  const published = JSON.parse(readFileSync(join(root, 'published.json'), 'utf8'))
  return {
    id: published.id,
    createdAt: published.createdAt,
    runtimeVersion: runtime,
    launchAsset: launch,
    assets: files.assets.map(a => asset(a.path, a.ext)),
    // Keep it empty (ov-2050; test/signing.test.mjs holds it): `expo-manifest-filters`
    // is an unsigned header, and a key here is what it can filter on, which would let
    // the server force a downgrade.
    metadata: {},
    extra: { expoClient: published.expoClient, ...(commit ? { commit } : {}) },
  }
}

/// The `expo-signature` value over `body`: an RFC 8941 dictionary, as
/// expo-updates parses it. `privateKey` is a PEM or an opened KeyObject.
export function signManifest(body, privateKey, keyid = KEYID) {
  const sig = sign('sha256', Buffer.from(body, 'utf8'), privateKey).toString('base64')
  return `sig="${sig}", keyid="${keyid}", alg="${ALG}"`
}

export function parseSignature(header) {
  const out = {}
  for (const part of header.split(',')) {
    const m = part.trim().match(/^([a-z0-9_.*-]+)="((?:[^"\\]|\\.)*)"$/)
    if (!m) throw new Error(`malformed expo-signature: ${part.trim()}`)
    out[m[1]] = m[2].replace(/\\(.)/g, '$1')
  }
  return out
}

/// What expo-updates on the device does with a manifest when a certificate is
/// pinned: refuse it unless `signature` is present, names the pinned keyid, and
/// verifies over the exact `body` with the pinned certificate's key, which must
/// itself be valid now and issued for code signing.
///
/// The algorithm name chooses nothing (ov-2050): the device always verifies with
/// RSA and SHA-256. Its code to compare the name with the pinned one only logs a
/// difference and carries on, but 58.0.24 never gets there: reading the header
/// refuses any name but `rsa-v1_5-sha256`, the only one it knows, and takes no
/// name as that one. test/signing.test.mjs reads this in the installed package,
/// so an expo-updates that learns another name fails there.
export function verifyManifest({ body, signature, certificatePem, keyid = KEYID, now = new Date() }) {
  const cert = new X509Certificate(certificatePem)
  if (!(cert.keyUsage ?? []).includes(CODE_SIGNING_EKU)) throw new Error('pinned certificate is not for code signing')
  if (now < new Date(cert.validFrom) || now > new Date(cert.validTo)) throw new Error('pinned certificate is not valid now')
  if (!signature) throw new Error('No expo-signature header specified')
  const parsed = parseSignature(signature)
  if (!parsed.sig) throw new Error('expo-signature has no sig')
  if ((parsed.alg ?? ALG) !== ALG) throw new Error(`Invalid code signing algorithm name: ${parsed.alg}`)
  if ((parsed.keyid ?? DEFAULT_KEYID) !== keyid) throw new Error(`Key with keyid=${parsed.keyid} from signature not found in client configuration`)
  if (!verify('sha256', Buffer.from(body, 'utf8'), cert.publicKey, Buffer.from(parsed.sig, 'base64'))) {
    throw new Error('Manifest download was successful, but signature was incorrect')
  }
  return JSON.parse(body)
}

/// Whether a build with `runtime` runs the update it received: throws unless
/// the manifest verifies as above and was made for that runtime. The device
/// checks the two at different times. It verifies the signature before it
/// downloads anything, but it may download a signed update for another build:
/// it never picks that one to run (expo-updates' launcher selection policy,
/// which test/signing.test.mjs reads in the installed package).
export function updateFor({ runtime, ...received }) {
  const manifest = verifyManifest(received)
  if (manifest.runtimeVersion !== runtime) throw new Error(`the update is for the build ${manifest.runtimeVersion}, not ${runtime}`)
  return manifest
}

/// Writes `manifest-<platform>.json` and, with a key, `manifest-<platform>.sig`
/// for each platform the update at `root` was exported for. Without a key the
/// manifest goes unsigned, and an app that pins a certificate refuses it.
/// It shows and asks nothing, so a release never goes through it: local/sign.mjs
/// makes those. This is for unsigned exports, test builds and tests.
export function signUpdate(root, { runtime, origin, privateKeyPem }) {
  const metadata = JSON.parse(readFileSync(join(root, 'metadata.json'), 'utf8'))
  const signed = []
  for (const platform of Object.keys(metadata.fileMetadata ?? {})) {
    const manifest = buildManifest(root, platform, runtime, origin)
    if (!manifest) continue
    const body = JSON.stringify(manifest)
    writeFileSync(join(root, `manifest-${platform}.json`), body)
    if (privateKeyPem) writeFileSync(join(root, `manifest-${platform}.sig`), signManifest(body, privateKeyPem))
    signed.push(platform)
  }
  return signed
}
