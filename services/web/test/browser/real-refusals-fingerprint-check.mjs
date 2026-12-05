// ov-1657: revoke.mjs picks the scratch device out of `client list` by the
// fingerprint of this window's own passkey, so a device the owner adds during
// the sitting is never offered for revoking. This checks that derivation
// against a real browser's passkey: the relay fixture's key line (which
// crates/web's `public_line_for` must reproduce) and the fingerprint the
// relay records for it. Then it breaks the input, to show the check can fail.
//
// Then, in a headless Chrome on localhost with a virtual authenticator,
// `ownFingerprint` must answer null before any passkey (without creating the
// app's database), this authenticator's key once the page stores it, and null
// for a stored passkey this authenticator never made.
//
//   node test/browser/real-refusals-fingerprint-check.mjs
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { chromium } from 'playwright-core'
import { ownFingerprint, passkeyFingerprint } from './real-refusals/revoke.mjs'

const fixture = JSON.parse(readFileSync(new URL('../../../relay/test/fixtures/passkey-proof.json', import.meta.url), 'utf8'))
const failures = []
for (const [name, entry] of Object.entries(fixture).filter(([, e]) => e?.publicKey && e?.fingerprint)) {
  // The line's blob: type, curve, point, rp id. The point is the third string.
  const blob = Buffer.from(entry.publicKey.split(' ')[1], 'base64')
  let at = 0
  const string = () => {
    const length = blob.readUInt32BE(at)
    const out = blob.subarray(at + 4, at + 4 + length)
    at += 4 + length
    return out
  }
  string()
  string()
  const point = string()
  const spki = Buffer.concat([Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex'), point])
  const ours = passkeyFingerprint(spki, entry.rpId)
  const wrongRp = passkeyFingerprint(spki, `${entry.rpId}.evil`)
  const flipped = Buffer.from(spki)
  flipped[flipped.length - 1] ^= 1
  const wrongKey = passkeyFingerprint(flipped, entry.rpId)
  const row = { name, rpId: entry.rpId, fixture: entry.fingerprint, ours, wrongRp, wrongKey }
  console.log(JSON.stringify(row))
  if (ours !== entry.fingerprint) failures.push(`${name}: ${ours} is not the fixture's ${entry.fingerprint}`)
  if (wrongRp === entry.fingerprint || wrongKey === entry.fingerprint) failures.push(`${name}: a different rp id or key gave the same fingerprint`)
  if (passkeyFingerprint(spki.subarray(0, 90), entry.rpId) !== null) failures.push(`${name}: a short SPKI was accepted`)
}
// This window's own key, as the holder reads it.
const server = createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>x</title>') }).listen(0)
const url = `http://localhost:${server.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const page = await browser.newPage()
await page.goto(url)
const cdp = await page.context().newCDPSession(page)
await cdp.send('WebAuthn.enable', { enableUI: false })
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } })
const state = { page, cdp, authenticatorId }
const store = (id, spki) => page.evaluate(([id, spki]) => new Promise((ok, no) => {
  const open = indexedDB.open('farcooler', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('device')
  open.onsuccess = () => { const tx = open.result.transaction('device', 'readwrite'); tx.objectStore('device').put({ passkey: { id: new Uint8Array(id), spki: new Uint8Array(spki) } }, 'this'); tx.oncomplete = () => { open.result.close(); ok() }; tx.onerror = () => no(tx.error) }
}), [id, spki])
const before = await ownFingerprint(state)
const made = await page.evaluate(async () => {
  const c = await navigator.credentials.create({ publicKey: { rp: { id: 'localhost', name: 'x' }, user: { id: new Uint8Array(16), name: 'x', displayName: 'x' }, challenge: new Uint8Array(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' } } })
  return { id: Array.from(new Uint8Array(c.rawId)), spki: Array.from(new Uint8Array(c.response.getPublicKey())) }
})
await store(made.id, made.spki)
const own = await ownFingerprint(state)
const expected = passkeyFingerprint(made.spki, 'localhost')
await store(made.id.map(b => b ^ 1), made.spki)
const foreign = await ownFingerprint(state)
console.log(JSON.stringify({ before, own, expected, foreign }))
await browser.close(); server.close()
if (!(before === null && own && own === expected && foreign === null)) failures.push('ownFingerprint: wanted null, then this authenticator’s key, then null for a passkey it never made')

if (!Object.keys(fixture).length || failures.length) {
  console.error(failures.join('\n') || 'no fixture entries')
  process.exit(1)
}
console.log('ok: revoke.mjs fingerprints a real passkey as the relay does, and only this window’s own')
