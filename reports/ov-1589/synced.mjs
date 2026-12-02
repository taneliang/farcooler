// ov-1589: one passkey in two Chromium profiles, as a passkey provider's sync
// would leave it. Research harness, not run by CI.
//
//   node synced.mjs make    <state.json> <rpId>   profile A makes the passkey
//   node synced.mjs assert  <state.json> <b64url> profile B signs <b64url>
//   node synced.mjs replace <state.json>          profile B makes "a new passkey"
//
// Profile B gets A's credential through the DevTools WebAuthn domain
// (getCredentials -> addCredential) with backupEligibility/backupState set,
// the flags a synced passkey carries. Chromium keeps the PRF secret out of
// that export, so B answers no PRF (measured; ov-779 saw the same).
import { chromium } from 'playwright-core'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const [mode, stateFile, arg] = process.argv.slice(2)
const scratch = process.env.FARCOOLER_SCRATCH ?? tmpdir()
// The handle device.ts `userHandle` derives for one account.
const HANDLE = Buffer.alloc(32, 7)

async function profile(rpId, credential) {
  const ctx = await chromium.launchPersistentContext(mkdtempSync(join(scratch, 'fc1589-')), { executablePath: process.env.CHROME_PATH })
  await ctx.route(`https://${rpId}/**`, r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>ov-1589</title>' }))
  const page = ctx.pages()[0] ?? (await ctx.newPage())
  await page.goto(`https://${rpId}/`)
  const cdp = await ctx.newCDPSession(page)
  await cdp.send('WebAuthn.enable', { enableUI: false })
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  })
  if (credential) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: { ...credential, backupEligibility: true, backupState: true } })
  const held = async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
  return { ctx, page, held }
}

const create = (page, rpId) =>
  page.evaluate(
    async ({ rpId, handle }) => {
      const c = await navigator.credentials.create({
        publicKey: {
          rp: { id: rpId, name: 'Far Cooler' },
          user: { id: Uint8Array.from(handle), name: 'scratch@example.invalid', displayName: 'scratch' },
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
          authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'discouraged' },
          attestation: 'none',
          extensions: { prf: {} },
        },
      })
      const b = x => btoa(String.fromCharCode(...new Uint8Array(x)))
      return { id: b(c.rawId), spki: b(c.response.getPublicKey()) }
    },
    { rpId, handle: [...HANDLE] },
  )

if (mode === 'make') {
  const rpId = arg
  const A = await profile(rpId)
  const made = await create(A.page, rpId)
  const [credential] = await A.held()
  writeFileSync(stateFile, JSON.stringify({ rpId, ...made, credential }))
  await A.ctx.close()
  console.log(JSON.stringify({ made: made.id }))
} else if (mode === 'assert') {
  const state = JSON.parse(readFileSync(stateFile, 'utf8'))
  const B = await profile(state.rpId, state.credential)
  const out = await B.page.evaluate(
    async ({ rpId, id, challenge }) => {
      const from = s => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (s.length % 4)) % 4)), c => c.charCodeAt(0))
      const b = x => btoa(String.fromCharCode(...new Uint8Array(x)))
      const c = await navigator.credentials.get({
        publicKey: { challenge: from(challenge), rpId, allowCredentials: [{ type: 'public-key', id: from(id.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')) }], userVerification: 'discouraged', extensions: { prf: { eval: { first: new TextEncoder().encode('farcooler-web prf v1') } } } },
      })
      return { authenticatorData: b(c.response.authenticatorData), clientDataJSON: b(c.response.clientDataJSON), signature: b(c.response.signature), prf: !!c.getClientExtensionResults().prf?.results?.first }
    },
    { rpId: state.rpId, id: state.id, challenge: arg },
  )
  await B.ctx.close()
  console.log(JSON.stringify(out))
} else if (mode === 'replace') {
  const state = JSON.parse(readFileSync(stateFile, 'utf8'))
  const B = await profile(state.rpId, state.credential)
  const before = (await B.held()).map(c => c.credentialId)
  const made = await create(B.page, state.rpId)
  const after = (await B.held()).map(c => c.credentialId)
  await B.ctx.close()
  console.log(JSON.stringify({ before, made: made.id, after, oldStillHeld: after.includes(state.credential.credentialId) }))
} else {
  console.error('mode: make | assert | replace')
  process.exit(2)
}
