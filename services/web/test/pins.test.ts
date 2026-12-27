// A synced passkey vouches for runner pins (src/client/pins.ts, ov-1597): a
// browser with the same passkey takes a pin from the relay only with a valid
// signature from its own credential, and a forged or swapped one is refused.
// The passkey is a P-256 key in software, signing exactly what an
// authenticator signs (authenticator data ‖ SHA-256(clientDataJSON), DER).
// The relay is played by the test, and is the adversary in half of them.

import { describe, expect, it } from 'vitest'

import type { Asked, Device, Granted, Signed } from '../src/client/device'
import { type AppList, passkeyOrigins } from '../src/client/passkey-origins'
import { admits, checkRecord, type Expect, PIN_VERSION, type PinRecord, pinKey, preparePins, provenKey, raised, rawSignature, savePins, verifyAssertion, vouchedRunners } from '../src/client/pins'
import { claimOf, RestoringLogin } from '../src/client/restore-login'
import { noted, RETIRED_MAX, taking, together } from '../src/client/retired'
import { b64url, copyOf, deriveKeys, openCopy, restore, type RestoreDeps, sealCopy, syncCopy, type Vault } from '../src/client/vault'
import { sha, type SoftPasskey, softPasskey as softPasskeyFor, utf8 } from './soft-passkey'

const RP = 'app.canary.farcooler.com'
const ACCOUNT = 'user_OWNER'
const HANDLE = new Uint8Array(32).fill(9)
const STUDIO: Granted = { id: 'r1', label: 'studio', user: 'owner', host_key: 'SHA256:studiohostkey', token: 'tok', why: '' }
const BUILD: Granted = { id: 'r2', label: 'build-box', user: 'owner', host_key: 'SHA256:buildhostkey', token: 'tok', why: '' }

const softPasskey = (fill?: number) => softPasskeyFor(RP, fill)

const bytesOf = (signed: Signed) => ({
  authenticatorData: new Uint8Array(signed.authenticatorData),
  clientDataJSON: new Uint8Array(signed.clientDataJSON),
  signature: new Uint8Array(signed.signature),
})

function deviceWith(passkey: SoftPasskey, runners: Granted[], pinnedAt: Record<string, number> = {}): Device {
  return { account: ACCOUNT, passkey: { id: passkey.id, spki: passkey.spki }, runners, pinnedAt }
}

/// The relay's record of a statement the passkey signed at enrollment.
async function vouched(passkey: SoftPasskey, runners: Granted[], pinnedAt: Record<string, number> = {}, now = 1000): Promise<PinRecord> {
  const prepared = (await preparePins(deviceWith(passkey, runners, pinnedAt), RP, now))!
  const signed = await passkey.sign(prepared.challenge)
  return recordOf(prepared.text, signed, b64url(passkey.id))
}

async function recordOf(statement: string, signed: Signed, credential: string): Promise<PinRecord> {
  return {
    id: b64url(await sha(utf8(statement))),
    credential,
    statement,
    authenticatorData: b64url(new Uint8Array(signed.authenticatorData)),
    clientDataJSON: b64url(new Uint8Array(signed.clientDataJSON)),
    signature: b64url(new Uint8Array(signed.signature)),
  }
}

const expectFor = (passkey: SoftPasskey): Expect => ({ account: ACCOUNT, credential: b64url(passkey.id), spki: passkey.spki, rpId: RP })

describe('a statement the passkey signed', () => {
  it('names this build, the account, the passkey and each runner it can dial with its host key', async () => {
    const passkey = await softPasskey()
    const prepared = (await preparePins(deviceWith(passkey, [STUDIO, { ...BUILD, why: 'pending' }], { [pinKey('r1', STUDIO.host_key)]: 500 }), RP, 1000))!
    expect(prepared.statement).toEqual({
      v: PIN_VERSION,
      rp: RP,
      account: ACCOUNT,
      credential: b64url(passkey.id),
      spki: b64url(passkey.spki),
      issued: 1000,
      runners: [{ id: 'r1', label: 'studio', user: 'owner', host_key: STUDIO.host_key, at: 500 }],
    })
    expect(b64url(prepared.challenge)).toBe(b64url(await sha(utf8(prepared.text))))
    // Nothing to vouch for: no statement, and no touch.
    expect(await preparePins(deviceWith(passkey, [{ ...STUDIO, why: 'pending' }]), RP, 1)).toBeNull()
  })

  it('is accepted under its own passkey, and gives back the runner and its pin', async () => {
    const passkey = await softPasskey()
    const record = await vouched(passkey, [STUDIO])
    expect((await checkRecord(record, expectFor(passkey)))?.runners).toEqual([{ id: 'r1', label: 'studio', user: 'owner', host_key: STUDIO.host_key, at: 0 }])
    const got = await vouchedRunners([record], expectFor(passkey))
    expect(got?.runners).toEqual([{ id: 'r1', label: 'studio', user: 'owner', host_key: STUDIO.host_key, token: '', why: '' }])
  })
})

describe('a pin from the relay that the passkey did not sign', () => {
  it('is refused when the relay swaps the host key in a signed statement', async () => {
    const passkey = await softPasskey()
    const record = await vouched(passkey, [STUDIO])
    const forged = { ...record, statement: record.statement.replace(STUDIO.host_key, 'SHA256:attackerhostkey') }
    expect(forged.statement).toContain('attackerhostkey')
    expect(await checkRecord(forged, expectFor(passkey))).toBeNull()
    expect(await vouchedRunners([forged], expectFor(passkey))).toBeNull()
  })

  it('is refused when the relay re-signs a statement with a key of its own', async () => {
    const passkey = await softPasskey()
    const relay = await softPasskey()
    // The relay's statement names the real credential but its own public key.
    const prepared = (await preparePins({ ...deviceWith(passkey, [{ ...STUDIO, host_key: 'SHA256:attackerhostkey' }]), passkey: { id: passkey.id, spki: relay.spki } }, RP, 2000))!
    const swapped = await recordOf(prepared.text, await relay.sign(prepared.challenge), b64url(passkey.id))
    // Checked under the passkey's own key: refused.
    expect(await checkRecord(swapped, expectFor(passkey))).toBeNull()
    // And a fresh touch of the passkey never proves the relay's key to be it.
    const challenge = crypto.getRandomValues(new Uint8Array(32))
    const fresh = bytesOf(await passkey.sign(challenge))
    expect(await provenKey([swapped], b64url(passkey.id), RP, challenge, fresh)).toBeNull()
    const honest = await vouched(passkey, [STUDIO])
    expect(b64url((await provenKey([swapped, honest], b64url(passkey.id), RP, challenge, fresh))!)).toBe(b64url(passkey.spki))
  })

  it('is refused when it is another passkey’s, account’s or build’s', async () => {
    const passkey = await softPasskey()
    const other = await softPasskey(8)
    const record = await vouched(passkey, [STUDIO])
    expect(await checkRecord(record, expectFor(other))).toBeNull()
    expect(await checkRecord(record, { ...expectFor(passkey), account: 'user_SOMEONE' })).toBeNull()
    expect(await checkRecord(record, { ...expectFor(passkey), rpId: 'app.farcooler.com' })).toBeNull()
    // A record relabeled as another credential's.
    expect(await checkRecord({ ...record, credential: b64url(other.id) }, expectFor(passkey))).toBeNull()
  })

  it('is refused when the signature is over something else, without a touch, or from another origin', async () => {
    const passkey = await softPasskey()
    const prepared = (await preparePins(deviceWith(passkey, [STUDIO]), RP, 1))!
    const id = b64url(passkey.id)
    const cases: Signed[] = [
      await passkey.sign(crypto.getRandomValues(new Uint8Array(32))),
      await passkey.sign(prepared.challenge, { flags: 0x04 }),
      await passkey.sign(prepared.challenge, { origin: 'https://evil.example' }),
      await passkey.sign(prepared.challenge, { type: 'webauthn.create' }),
      await passkey.sign(prepared.challenge, { crossOrigin: true }),
      await passkey.sign(prepared.challenge, { rp: 'evil.example', origin: `https://${RP}` }),
    ]
    for (const signed of cases) expect(await checkRecord(await recordOf(prepared.text, signed, id), expectFor(passkey))).toBeNull()
    expect(await checkRecord(await recordOf(prepared.text, await passkey.sign(prepared.challenge), id), expectFor(passkey))).not.toBeNull()
  })

  // ov-2026's C-3: an Android app's client data names its certificate, not the page.
  it('from an Android app, counts only for a certificate proto/android-apps.json lists for this host', async () => {
    const print = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(':')
    const hash = b64url(Uint8Array.from({ length: 32 }, (_, i) => i + 16))
    const app = (over: object = {}) => ({ package: 'com.farcooler.android.canary', sha256_cert_fingerprints: [print], ...over })
    const passkey = await softPasskey()
    const challenge = new Uint8Array(32).fill(3)
    const bytes = async (signed: Promise<Signed>) => {
      const { authenticatorData, clientDataJSON, signature } = await signed
      return { authenticatorData: new Uint8Array(authenticatorData), clientDataJSON: new Uint8Array(clientDataJSON), signature: new Uint8Array(signature) }
    }
    const signed = await bytes(passkey.sign(challenge, { origin: `android:apk-key-hash:${hash}` }))
    const takes = (list?: AppList) => verifyAssertion(passkey.spki, RP, challenge, signed, passkeyOrigins(RP, list))
    expect(await takes({ hosts: { [RP]: [app()] } })).toBe(true)
    expect(await verifyAssertion(passkey.spki, RP, challenge, signed), 'the list as it ships').toBe(false)
    expect(await takes({ hosts: { [RP]: [app({ sha256_cert_fingerprints: [print.replace('10', 'FF')] })] } })).toBe(false)
    expect(await takes({ hosts: { 'app.farcooler.com': [app()] } })).toBe(false)
    expect(await takes({ hosts: { [RP]: [app({ sha256_cert_fingerprints: [print.toLowerCase()] })] } }), 'malformed').toBe(false)
    expect(await takes({ hosts: {} })).toBe(false)
    // The page's own origin counts whatever the list says.
    const page = await bytes(passkey.sign(challenge))
    expect(await verifyAssertion(passkey.spki, RP, challenge, page, passkeyOrigins(RP, { hosts: { [RP]: [app()] } }))).toBe(true)
  })

  it('is refused when it isn’t a statement at all', async () => {
    const passkey = await softPasskey()
    const record = await vouched(passkey, [STUDIO])
    for (const statement of ['not json', '{}', JSON.stringify({ ...JSON.parse(record.statement), v: 'farcooler-pin-v2' })]) {
      const signed = await passkey.sign(await sha(utf8(statement)))
      expect(await checkRecord(await recordOf(statement, signed, b64url(passkey.id)), expectFor(passkey))).toBeNull()
    }
    expect(await checkRecord({ ...record, signature: '!!' }, expectFor(passkey))).toBeNull()
  })
})

describe('several statements', () => {
  it('give the newest pin per runner, whichever order the relay lists them in', async () => {
    const passkey = await softPasskey()
    const old = await vouched(passkey, [STUDIO, BUILD], { [pinKey('r1', STUDIO.host_key)]: 100, [pinKey('r2', BUILD.host_key)]: 100 }, 100)
    const rekeyed = { ...STUDIO, host_key: 'SHA256:studionewkey' }
    const fresh = await vouched(passkey, [rekeyed], { [pinKey('r1', rekeyed.host_key)]: 300 }, 300)
    for (const order of [[old, fresh], [fresh, old]]) {
      const got = await vouchedRunners(order, expectFor(passkey))
      expect(Object.fromEntries(got!.runners.map(r => [r.id, r.host_key]))).toEqual({ r1: 'SHA256:studionewkey', r2: BUILD.host_key })
      expect(got!.pinnedAt[pinKey('r1', 'SHA256:studionewkey')]).toBe(300)
    }
  })

  it('a forged one among them is dropped and the signed ones still count', async () => {
    const passkey = await softPasskey()
    const good = await vouched(passkey, [STUDIO])
    const forgedSource = await vouched(passkey, [BUILD], { [pinKey('r2', BUILD.host_key)]: 900 }, 900)
    const forged = { ...forgedSource, statement: forgedSource.statement.replace(BUILD.host_key, 'SHA256:attackerhostkey') }
    const got = await vouchedRunners([forged, good], expectFor(passkey))
    expect(got!.runners.map(r => r.host_key)).toEqual([STUDIO.host_key])
  })
})

describe('keeping a statement at the relay', () => {
  it('replaces the passkey’s statements it covers and any that don’t verify, and keeps the rest', async () => {
    const passkey = await softPasskey()
    const other = await softPasskey(8)
    const covered = await vouched(passkey, [STUDIO], { [pinKey('r1', STUDIO.host_key)]: 100 }, 100)
    // Another browser re-enrolled build-box since: newer than this one's.
    const newer = await vouched(passkey, [BUILD], { [pinKey('r2', BUILD.host_key)]: 900 }, 900)
    const junk = { ...covered, id: 'junk', statement: covered.statement.replace('studio', 'stud1o') }
    const othersOwn = await vouched(other, [STUDIO])
    const sent: any[] = []
    const call = async (route: string, body?: unknown) => {
      if (route === 'web/pins') return { status: 200, body: { pins: [covered, newer, junk, othersOwn] } }
      sent.push(body)
      return { status: 200, body: { ok: true } }
    }
    const device = deviceWith(passkey, [STUDIO, BUILD], { [pinKey('r1', STUDIO.host_key)]: 100, [pinKey('r2', BUILD.host_key)]: 500 })
    const prepared = (await preparePins(device, RP, 1000))!
    const signed = await passkey.sign(prepared.challenge)
    expect(await savePins(call, device, RP, prepared, signed)).toBe('saved')
    expect(sent).toHaveLength(1)
    expect(sent[0].statement).toBe(prepared.text)
    expect(sent[0].credential).toBe(b64url(passkey.id))
    expect(sent[0].replaces.sort()).toEqual([covered.id, 'junk'].sort())
    // What was sent verifies on another browser.
    expect(await checkRecord(await recordOf(sent[0].statement, signed, sent[0].credential), expectFor(passkey))).not.toBeNull()
  })

  it('says why the relay didn’t keep it', async () => {
    const passkey = await softPasskey()
    const device = deviceWith(passkey, [STUDIO])
    const prepared = (await preparePins(device, RP, 1))!
    const signed = await passkey.sign(prepared.challenge)
    const answering = (status: number, body: unknown = {}) => async (route: string) => (route === 'web/pins' ? { status: 200, body: { pins: [] } } : { status, body })
    expect(await savePins(answering(409, { error: 'full' }), device, RP, prepared, signed)).toBe('full')
    expect(await savePins(answering(503), device, RP, prepared, signed)).toBe('unreachable')
    expect(await savePins(answering(400), device, RP, prepared, signed)).toBe('refused')
  })
})

describe('the assertion check', () => {
  it('turns DER into r ‖ s and refuses anything else', async () => {
    const passkey = await softPasskey()
    const challenge = new Uint8Array(32).fill(3)
    const signed = bytesOf(await passkey.sign(challenge))
    expect(await verifyAssertion(passkey.spki, RP, challenge, signed)).toBe(true)
    expect(rawSignature(signed.signature)).toHaveLength(64)
    expect(rawSignature(Uint8Array.of(...signed.signature, 0))).toBeNull()
    expect(rawSignature(new Uint8Array(70))).toBeNull()
    // A negative integer (top bit set without the zero in front).
    expect(rawSignature(Uint8Array.of(0x30, 6, 0x02, 1, 0x80, 0x02, 1, 1))).toBeNull()
    // A needless leading zero.
    expect(rawSignature(Uint8Array.of(0x30, 7, 0x02, 2, 0, 1, 0x02, 1, 1))).toBeNull()
    expect(rawSignature(Uint8Array.of(0x30, 6, 0x02, 1, 1, 0x02, 1, 1))).not.toBeNull()
  })
})

// MARK: Two browsers, one synced passkey

/// Browser B's one touch, as `askForCopy` answers for the synced passkey, with
/// or without the provider having synced its PRF secret.
function askedOf(passkey: SoftPasskey, prf: Uint8Array | null): RestoreDeps['ask'] {
  return async () => {
    const challenge = crypto.getRandomValues(new Uint8Array(32))
    return { id: passkey.id, userHandle: HANDLE, prf: prf ? { output: prf, uv: false } : null, challenge, assertion: bytesOf(await passkey.sign(challenge)) } satisfies Asked
  }
}

describe('a second browser with the same passkey', () => {
  it('without PRF sync, gets its runners and pins from the statements alone', async () => {
    const passkey = await softPasskey()
    const pins = [await vouched(passkey, [STUDIO], { [pinKey('r1', STUDIO.host_key)]: 400 })]
    const done = await restore({ ask: askedOf(passkey, null) }, ACCOUNT, HANDLE, [], pins, RP)
    expect(done.ok).toBe(true)
    if (!done.ok) return
    expect(b64url(done.device.passkey!.spki)).toBe(b64url(passkey.spki))
    expect(done.device.runners).toEqual([{ ...STUDIO, token: '' }])
    expect(done.device.pinnedAt).toEqual({ [pinKey('r1', STUDIO.host_key)]: 400 })
    expect(done.vaultKey).toBeNull()
  })

  it('without PRF sync, and a sealed copy it can’t open, still gets them from the statements', async () => {
    const passkey = await softPasskey()
    const pins = [await vouched(passkey, [STUDIO])]
    const vaults: Vault[] = [{ credential: b64url(passkey.id), uv: false, sealed: 'AAAA' }]
    const done = await restore({ ask: askedOf(passkey, null) }, ACCOUNT, HANDLE, vaults, pins, RP)
    expect(done.ok && done.device.runners?.map(r => r.host_key)).toEqual([STUDIO.host_key])
    // With no statements it is the old answer.
    expect(await restore({ ask: askedOf(passkey, null) }, ACCOUNT, HANDLE, vaults, [], RP)).toEqual({ ok: false, word: 'no_prf' })
  })

  it('with PRF sync, opens the sealed copy and adds a runner only a statement holds', async () => {
    const passkey = await softPasskey()
    const prf = new Uint8Array(32).fill(5)
    const keys = await deriveKeys(prf)
    const sealed = await sealCopy(keys.vaultKey, ACCOUNT, passkey.id, { v: 1, spki: b64url(passkey.spki), registered: true, runners: [STUDIO] })
    // The copy is older for studio; a statement holds build-box, which a
    // browser without PRF enrolled, and a stale studio pin that must not win.
    const pins = [await vouched(passkey, [{ ...STUDIO, host_key: 'SHA256:stale' }, BUILD], { [pinKey('r1', 'SHA256:stale')]: 50, [pinKey('r2', BUILD.host_key)]: 60 })]
    const done = await restore({ ask: askedOf(passkey, prf) }, ACCOUNT, HANDLE, [{ credential: b64url(passkey.id), uv: false, sealed }], pins, RP)
    expect(done.ok).toBe(true)
    if (!done.ok) return
    expect(done.device.runners).toEqual([STUDIO, { ...BUILD, token: '' }])
    expect(done.device.registered).toBe(true)
    expect(done.device.prfUv).toBe(false)
    expect(done.vaultKey).not.toBeNull()
  })

  it('with PRF sync and no copy yet, gets the statements and the key to make one', async () => {
    const passkey = await softPasskey()
    const prf = new Uint8Array(32).fill(5)
    const done = await restore({ ask: askedOf(passkey, prf) }, ACCOUNT, HANDLE, [], [await vouched(passkey, [STUDIO])], RP)
    expect(done.ok).toBe(true)
    if (!done.ok) return
    expect(done.device.runners?.map(r => r.id)).toEqual(['r1'])
    expect(done.device.prfUv).toBe(false)
    expect(done.vaultKey).not.toBeNull()
  })

  it('refuses statements the relay forged or swapped, and keeps nothing', async () => {
    const passkey = await softPasskey()
    const relay = await softPasskey()
    const record = await vouched(passkey, [STUDIO])
    const forged = { ...record, statement: record.statement.replace(STUDIO.host_key, 'SHA256:attackerhostkey') }
    expect(await restore({ ask: askedOf(passkey, null) }, ACCOUNT, HANDLE, [], [forged], RP)).toEqual({ ok: false, word: 'unverified' })
    // A whole statement under the relay's own key, naming the real credential.
    const prepared = (await preparePins({ ...deviceWith(passkey, [STUDIO]), passkey: { id: passkey.id, spki: relay.spki } }, RP, 1))!
    const swapped = await recordOf(prepared.text, await relay.sign(prepared.challenge), b64url(passkey.id))
    expect(await restore({ ask: askedOf(passkey, null) }, ACCOUNT, HANDLE, [], [swapped], RP)).toEqual({ ok: false, word: 'unverified' })
  })

  it('refuses another account’s passkey, and says when it has nothing for the one touched', async () => {
    const passkey = await softPasskey()
    const pins = [await vouched(passkey, [STUDIO])]
    const otherHandle: RestoreDeps['ask'] = async (ids, uv) => ({ ...(await askedOf(passkey, null)(ids, uv)), userHandle: new Uint8Array(32).fill(1) })
    expect(await restore({ ask: otherHandle }, ACCOUNT, HANDLE, [], pins, RP)).toEqual({ ok: false, word: 'other_account' })
    const stranger = await softPasskey(8)
    expect(await restore({ ask: askedOf(stranger, null) }, ACCOUNT, HANDLE, [], pins, RP)).toEqual({ ok: false, word: 'not_found' })
  })
})

// ov-1952 (reports/ov-1927 W-3): the relay can hand back an older statement or
// sealed copy, which re-pins a host key rotated because it leaked. A browser
// keeps the newest pin it has held per runner and refuses anything older.
describe('a relay that rolls a browser back to an older host key', () => {
  const ROTATED: Granted = { ...STUDIO, host_key: 'SHA256:rotatedhostkey' }
  const oldKey = pinKey('r1', STUDIO.host_key)
  const newKey = pinKey('r1', ROTATED.host_key)

  it('floors rise to the newest pin a device holds, and admit only that key or a newer one', () => {
    const device: Device = { account: ACCOUNT, runners: [ROTATED], pinnedAt: { [newKey]: 900 } }
    const floor = raised(raised(undefined, { account: ACCOUNT, runners: [STUDIO], pinnedAt: { [oldKey]: 100 } }), device)
    expect(floor).toEqual({ r1: { host_key: ROTATED.host_key, at: 900 } })
    expect(admits(floor, 'r1', ROTATED.host_key, 0)).toBe(true)
    expect(admits(floor, 'r1', STUDIO.host_key, 100)).toBe(false)
    expect(admits(floor, 'r1', STUDIO.host_key, 900)).toBe(false)
    expect(admits(floor, 'r1', 'SHA256:later', 901)).toBe(true)
    expect(admits(floor, 'r9', 'SHA256:other', 0)).toBe(true)
    expect(admits(undefined, 'r1', STUDIO.host_key, 0)).toBe(true)
  })

  it('is refused from the statements: the older pin is dropped, a newer or unseen runner stays', async () => {
    const passkey = await softPasskey()
    const old = await vouched(passkey, [STUDIO, BUILD], { [oldKey]: 100, [pinKey('r2', BUILD.host_key)]: 100 })
    const floor = { r1: { host_key: ROTATED.host_key, at: 900 } }
    const got = await vouchedRunners([old], { ...expectFor(passkey), floor })
    expect(got?.runners.map(r => r.id)).toEqual(['r2'])
    // Without the floor the leaked key would be pinned again.
    expect((await vouchedRunners([old], expectFor(passkey)))?.runners.map(r => r.host_key)).toContain(STUDIO.host_key)
    // A statement that is newer than the floor is a real rotation, and is kept.
    const later = await vouched(passkey, [{ ...STUDIO, host_key: 'SHA256:evenlater' }], { [pinKey('r1', 'SHA256:evenlater')]: 1500 })
    expect((await vouchedRunners([old, later], { ...expectFor(passkey), floor }))?.runners.map(r => r.host_key)).toContain('SHA256:evenlater')
  })

  it('is refused at restore, from an older sealed copy as from older statements', async () => {
    const passkey = await softPasskey()
    const prf = new Uint8Array(32).fill(5)
    const keys = await deriveKeys(prf)
    // The relay returns the copy sealed before the rotation, and the old statement.
    const sealed = await sealCopy(keys.vaultKey, ACCOUNT, passkey.id, { v: 1, spki: b64url(passkey.spki), registered: true, runners: [STUDIO, BUILD] })
    const pins = [await vouched(passkey, [STUDIO], { [oldKey]: 100 })]
    const vaults = [{ credential: b64url(passkey.id), uv: false, sealed }]
    const floor = { r1: { host_key: ROTATED.host_key, at: 900 } }
    const done = await restore({ ask: askedOf(passkey, prf) }, ACCOUNT, HANDLE, vaults, pins, RP, floor)
    expect(done.ok && done.device.runners?.map(r => r.id)).toEqual(['r2'])
    // The statements alone, with no copy, are held to it the same way.
    const bare = await restore({ ask: askedOf(passkey, null) }, ACCOUNT, HANDLE, [], pins, RP, floor)
    expect(bare.ok && bare.device.runners).toEqual([])
    // A browser that has seen nothing newer takes the copy whole.
    const fresh = await restore({ ask: askedOf(passkey, prf) }, ACCOUNT, HANDLE, vaults, pins, RP, {})
    expect(fresh.ok && fresh.device.runners?.map(r => r.host_key)).toEqual([STUDIO.host_key, BUILD.host_key])
  })
})

// The touch that brings the runners back also signs in (restore-login.ts,
// ov-2036): the runner gets the signature only once the statements check out
// with it.
describe('a login that restores', () => {
  const data = crypto.getRandomValues(new Uint8Array(32))

  function login(records: PinRecord[], answers: SoftPasskey, over: { refuse?: number; claimed?: PinRecord[] } = {}) {
    const restored: Device[] = []
    let refusals = over.refuse ?? 0
    const asked: string[] = []
    const claim = claimOf(over.claimed ?? records, ACCOUNT, null)!
    const signing = new RestoringLogin(claim, {
      ask: async (_ids, _uv, challenge) => {
        asked.push(b64url(challenge))
        if (refusals-- > 0) throw new Error('declined')
        return { id: answers.id, userHandle: HANDLE, prf: null, challenge, assertion: bytesOf(await answers.sign(challenge)) }
      },
      restore: ask => restore({ ask }, ACCOUNT, HANDLE, [], records, RP),
      restored: async done => void restored.push(done.device),
    })
    return { signing, restored, asked, claim }
  }

  it('signs the login’s own data once, and brings the device back with it', async () => {
    const passkey = await softPasskey()
    const l = login([await vouched(passkey, [STUDIO])], passkey)
    expect(l.claim.runner).toEqual({ ...STUDIO, token: '' })
    const signed = await l.signing.assert(data)
    expect(await verifyAssertion(passkey.spki, RP, data, bytesOf(signed))).toBe(true)
    expect(l.asked).toEqual([b64url(data)])
    expect(l.signing.signed).toBe(true)
    expect(l.restored[0].runners?.map(r => r.host_key)).toEqual([STUDIO.host_key])
    // The touch is spent.
    await expect(l.signing.assert(data)).rejects.toThrow('unproven')
    expect(l.asked).toHaveLength(1)
  })

  it('never gives the signature to a host the relay swapped in, or to another passkey’s key', async () => {
    const passkey = await softPasskey()
    const honest = await vouched(passkey, [STUDIO])
    const swapped = { ...honest, statement: honest.statement.replace(STUDIO.host_key, 'SHA256:attacker') }
    // Alone, the forged statement restores nothing.
    const forged = login([swapped], passkey)
    expect(forged.claim.runner.host_key).toBe('SHA256:attacker')
    await expect(forged.signing.assert(data)).rejects.toThrow('unproven')
    expect(forged.signing.done).toEqual({ ok: false, word: 'unverified' })
    // Beside an honest one the device comes back, and that host still gets nothing.
    const beside = login([swapped, honest], passkey, { claimed: [swapped] })
    await expect(beside.signing.assert(data)).rejects.toThrow('unproven')
    expect(beside.signing.signed).toBe(false)
    expect(beside.restored[0].runners?.map(r => r.host_key)).toEqual([STUDIO.host_key])
    // Another of the account's passkeys answered: its own runners, not this login.
    const other = await softPasskey(8)
    const switched = login([honest, await vouched(other, [BUILD])], other, { claimed: [honest] })
    await expect(switched.signing.assert(data)).rejects.toThrow('unproven')
    expect(switched.restored[0].runners?.map(r => r.id)).toEqual(['r2'])
  })

  it('lets a login go that came up with nothing signed, and keeps one it signed', async () => {
    const passkey = await softPasskey()
    const honest = await vouched(passkey, [STUDIO])
    const forged = { ...honest, statement: honest.statement.replace(STUDIO.host_key, 'SHA256:attacker') }
    const runner = () => ({ freed: 0, free() { this.freed++ } })
    // The relay's own host says "logged in" to the public key, and never asks for the signature.
    const theirs = runner()
    const l = login([forged], passkey)
    await expect(l.signing.over(Promise.resolve(theirs))).rejects.toThrow('unproven')
    expect([theirs.freed, l.asked, l.signing.done, l.restored]).toEqual([1, [], null, []])
    // So too when it asked, and the statements didn't check out.
    const asked = login([forged], passkey)
    const pushing = runner()
    await expect(asked.signing.over(asked.signing.assert(data).catch(() => {}).then(() => pushing))).rejects.toThrow('unproven')
    expect(pushing.freed).toBe(1)
    const ours = runner()
    const good = login([honest], passkey)
    expect(await good.signing.over(good.signing.assert(data).then(() => ours))).toBe(ours)
    expect(ours.freed).toBe(0)
  })

  it('may be asked again after a refusal, and keeps nothing from it', async () => {
    const passkey = await softPasskey()
    const l = login([await vouched(passkey, [STUDIO])], passkey, { refuse: 1 })
    await expect(l.signing.assert(data)).rejects.toThrow('declined')
    expect([l.signing.refused, l.signing.done, l.restored]).toEqual([true, null, []])
    await l.signing.assert(data)
    expect([l.signing.refused, l.signing.signed]).toEqual([false, true])
  })

  it('dials what the newest statement claims, the runner the address names, and nothing of another account’s', async () => {
    const passkey = await softPasskey()
    const records = [await vouched(passkey, [STUDIO], {}, 10), await vouched(passkey, [BUILD, STUDIO], {}, 20)]
    expect(claimOf(records, ACCOUNT, null)?.runner.id).toBe('r2')
    expect(claimOf(records, ACCOUNT, 'r1')?.runner.id).toBe('r1')
    expect(claimOf(records, ACCOUNT, 'elsewhere')).toBeNull()
    expect(claimOf(records, 'user_ELSE', null)).toBeNull()
    expect(claimOf([{ ...records[0], statement: 'not json' }], ACCOUNT, null)).toBeNull()
  })
})

// ov-2156 (reports/ov-1953 W-3): Sign Out clears the floor, so the rotation is
// recorded in what the passkey signs and in the sealed copy.
describe('a retired host key', () => {
  const NEW = 'SHA256:rotatedhostkey'
  const ROTATED: Granted = { ...STUDIO, host_key: NEW }
  const PRF = new Uint8Array(32).fill(5)
  const merge = (known: Granted[], added: Granted[]) => [...known.filter(k => !added.some(a => a.id === k.id)), ...added]

  /// A browser that held the old key and then took the new one.
  const rotated = (passkey: SoftPasskey, runners = [STUDIO, BUILD]): Device => {
    const before = deviceWith(passkey, runners, { [pinKey('r1', STUDIO.host_key)]: 100, [pinKey('r2', BUILD.host_key)]: 100 })
    const { left, ...kept } = taking(before, [ROTATED], merge, 900, true)
    expect(left).toEqual([])
    return { ...before, ...kept }
  }
  const sign = async (passkey: SoftPasskey, device: Device) => {
    const prepared = (await preparePins(device, RP, 1000))!
    return recordOf(prepared.text, await passkey.sign(prepared.challenge), b64url(passkey.id))
  }
  const sealedFor = async (passkey: SoftPasskey, device: Device): Promise<Vault> => ({
    credential: b64url(passkey.id),
    uv: false,
    sealed: await sealCopy((await deriveKeys(PRF)).vaultKey, ACCOUNT, passkey.id, copyOf(device)),
  })
  /// Sign Out, then sign in: no device and no floor, only what the relay hands back.
  const signIn = async (passkey: SoftPasskey, vaults: Vault[], pins: PinRecord[], prf: Uint8Array | null) => {
    const done = await restore({ ask: askedOf(passkey, prf) }, ACCOUNT, HANDLE, vaults, pins, RP, {})
    if (!done.ok) throw new Error(done.word)
    return done.device
  }
  const keysOf = (device: Device) => device.runners!.map(r => r.host_key)

  it('goes into the signed statement and the sealed copy when a runner’s key changes', async () => {
    const passkey = await softPasskey()
    const device = rotated(passkey)
    expect(device.retired).toEqual({ [STUDIO.host_key]: 900 })
    expect((await preparePins(device, RP, 1000))!.statement.retired).toEqual({ [STUDIO.host_key]: 900 })
    expect(copyOf(device).retired).toEqual({ [STUDIO.host_key]: 900 })
  })

  it('goes into both when Add Again is how the new key was taken, and the old statement is refused', async () => {
    const passkey = await softPasskey()
    const old = await vouched(passkey, [STUDIO, BUILD])
    // Add Again (app.ts `addAgain`) drops the runners and keeps the pin times.
    const { runners: _, ...dropped } = deviceWith(passkey, [STUDIO, BUILD], { [pinKey('r1', STUDIO.host_key)]: 100, [pinKey('r2', BUILD.host_key)]: 100 })
    // The same key back retires nothing.
    expect(taking(dropped, [STUDIO, BUILD], merge, 900, true).retired).toBeUndefined()
    const { left, ...kept } = taking(dropped, [ROTATED], merge, 900, true)
    expect(left).toEqual([])
    const device: Device = { ...dropped, ...kept }
    expect(device.retired).toEqual({ [STUDIO.host_key]: 900 })
    const newer = await sign(passkey, device)
    expect(JSON.parse(newer.statement).retired).toEqual({ [STUDIO.host_key]: 900 })
    expect(copyOf(device).retired).toEqual({ [STUDIO.host_key]: 900 })
    // Sign Out, then sign in.
    expect(keysOf(await signIn(passkey, [], [old, newer], null))).toEqual([BUILD.host_key, NEW])
    expect(keysOf(await signIn(passkey, [await sealedFor(passkey, device)], [old], PRF))).toEqual([NEW, BUILD.host_key])
    // Later pins keep the time the key was retired.
    expect(taking(device, [ROTATED], merge, 5000, true).retired).toEqual({ [STUDIO.host_key]: 900 })
  })

  it('is recorded across Add Again for a runner that came from a sealed copy with no pin time', async () => {
    const passkey = await softPasskey()
    const oldCopy = await sealedFor(passkey, deviceWith(passkey, [STUDIO, BUILD]))
    const restored = await signIn(passkey, [oldCopy], [], PRF)
    expect(restored.pinnedAt?.[pinKey('r1', STUDIO.host_key)]).toBeUndefined()
    // Add Again, as app.ts `addAgain` does it.
    const { runners: _, ...dropped } = { ...restored, pinnedAt: noted(restored) }
    expect(dropped.pinnedAt).toEqual({ [pinKey('r1', STUDIO.host_key)]: 0, [pinKey('r2', BUILD.host_key)]: 0 })
    const { left, ...kept } = taking(dropped, [ROTATED], merge, 900, true)
    expect(left).toEqual([])
    const device: Device = { ...dropped, ...kept }
    expect((await preparePins(device, RP, 1000))!.statement.retired).toEqual({ [STUDIO.host_key]: 900 })
    expect(copyOf(device).retired).toEqual({ [STUDIO.host_key]: 900 })
    // Sign Out, then sign in from the old copy beside the new statement.
    expect(keysOf(await signIn(passkey, [oldCopy], [await sign(passkey, device)], PRF))).toEqual([BUILD.host_key, NEW])
    // A time already held is kept.
    expect(noted(deviceWith(passkey, [STUDIO], { [pinKey('r1', STUDIO.host_key)]: 100 }))).toEqual({ [pinKey('r1', STUDIO.host_key)]: 100 })
  })

  it('is refused by a restore told of it, whatever the relay hands back', async () => {
    const passkey = await softPasskey()
    const known = { [STUDIO.host_key]: 900 }
    const old = await vouched(passkey, [STUDIO, BUILD], { [pinKey('r1', STUDIO.host_key)]: 100, [pinKey('r2', BUILD.host_key)]: 100 })
    const oldCopy = await sealedFor(passkey, deviceWith(passkey, [STUDIO, BUILD]))
    for (const [vaults, pins, prf] of [[[], [old], null], [[oldCopy], [old], PRF], [[oldCopy], [], PRF]] as const) {
      const done = await restore({ ask: askedOf(passkey, prf) }, ACCOUNT, HANDLE, [...vaults], [...pins], RP, {}, known)
      if (!done.ok) throw new Error(done.word)
      expect(keysOf(done.device)).toEqual([BUILD.host_key])
      expect(done.device.retired).toEqual(known)
    }
    // A pin made since the retirement is the runner's own join, and stays.
    const since = await vouched(passkey, [STUDIO], { [pinKey('r1', STUDIO.host_key)]: 1000 })
    const done = await restore({ ask: askedOf(passkey, null) }, ACCOUNT, HANDLE, [], [since], RP, {}, known)
    expect(done.ok && keysOf(done.device)).toEqual([STUDIO.host_key])
  })

  it('is refused after Sign Out from the old statement, though the newer one no longer names the runner', async () => {
    const passkey = await softPasskey()
    const old = await vouched(passkey, [STUDIO, BUILD])
    // The runner can't be dialed now, so only the retirement speaks for it.
    const device = rotated(passkey)
    const newer = await sign(passkey, { ...device, runners: [{ ...ROTATED, why: 'pending' }, BUILD] })
    expect(keysOf(await signIn(passkey, [], [old, newer], null))).toEqual([BUILD.host_key])
    expect(keysOf(await signIn(passkey, [], [newer, old], null))).toEqual([BUILD.host_key])
    // Nothing else tells this browser: without the newer statement it can't know.
    expect(keysOf(await signIn(passkey, [], [old], null))).toEqual([STUDIO.host_key, BUILD.host_key])
  })

  it('is refused after Sign Out from an old sealed copy and the old statement', async () => {
    const passkey = await softPasskey()
    const oldCopy = await sealedFor(passkey, deviceWith(passkey, [STUDIO, BUILD]))
    const old = await vouched(passkey, [STUDIO], { [pinKey('r1', STUDIO.host_key)]: 100 })
    const newer = await sign(passkey, rotated(passkey))
    const got = await signIn(passkey, [oldCopy], [old, newer], PRF)
    expect(got.runners!.map(r => [r.id, r.host_key])).toEqual([['r2', BUILD.host_key], ['r1', NEW]])
    expect(got.retired).toEqual({ [STUDIO.host_key]: 900 })
    // The next statement this browser signs carries it on.
    expect((await preparePins(got, RP, 2000))!.statement.retired).toEqual({ [STUDIO.host_key]: 900 })
  })

  it('is refused from the old statement by the sealed copy alone', async () => {
    const passkey = await softPasskey()
    const copy = await sealedFor(passkey, rotated(passkey, [STUDIO]))
    const old = await vouched(passkey, [STUDIO], { [pinKey('r1', STUDIO.host_key)]: 100 })
    expect(keysOf(await signIn(passkey, [copy], [old], PRF))).toEqual([NEW])
  })

  it('comes back only from the runner’s own join, and that survives Sign Out', async () => {
    const passkey = await softPasskey()
    const device = rotated(passkey)
    // Another device still holding the old key: not taken.
    const stale = taking(device, [STUDIO], merge, 2000, false)
    expect(stale.left).toEqual([STUDIO])
    expect(stale.runners.find(r => r.id === 'r1')!.host_key).toBe(NEW)
    // The runner itself shows that key again, its code matched.
    const own = taking(device, [STUDIO], merge, 2000, true)
    expect(own.left).toEqual([])
    const back: Device = { ...device, ...own }
    expect(back.retired).toEqual({ [STUDIO.host_key]: 900, [NEW]: 2000 })
    const statement = await sign(passkey, back)
    expect(keysOf(await signIn(passkey, [], [statement], null)).sort()).toEqual([BUILD.host_key, STUDIO.host_key])
    expect(keysOf(await signIn(passkey, [await sealedFor(passkey, back)], [], PRF)).sort()).toEqual([BUILD.host_key, STUDIO.host_key])
  })

  it('has its older statement replaced at the relay, and a statement that retires is not', async () => {
    const passkey = await softPasskey()
    const device = rotated(passkey)
    const old = await vouched(passkey, [STUDIO, BUILD])
    const saved = async (next: Device, kept: PinRecord[]) => {
      let replaces: string[] = []
      const prepared = (await preparePins(next, RP, 2000))!
      await savePins(async (route, body) => {
        if (route === 'web/pins') return { status: 200, body: { pins: kept } }
        replaces = (body as { replaces: string[] }).replaces
        return { status: 200, body: {} }
      }, next, RP, prepared, await passkey.sign(prepared.challenge))
      return replaces
    }
    expect(await saved(device, [old])).toEqual([old.id])
    // A browser that never heard of the rotation leaves the record of it be.
    expect(await saved(deviceWith(passkey, [ROTATED, BUILD], { [pinKey('r1', NEW)]: 5000, [pinKey('r2', BUILD.host_key)]: 5000 }), [await sign(passkey, device)])).toEqual([])
  })

  it('leaves this browser’s device at a sync with a copy that retired it', async () => {
    const passkey = await softPasskey()
    const { vaultKey } = await deriveKeys(PRF)
    let kept = await sealedFor(passkey, rotated(passkey))
    const stale = deviceWith(passkey, [STUDIO, BUILD])
    const call = async (route: string, body: unknown) => {
      if (route === 'web/vault') return { status: 200, body: { vaults: [kept] } }
      kept = { ...kept, sealed: (body as { sealed: string }).sealed }
      return { status: 200, body: {} }
    }
    expect(await syncCopy(call, vaultKey, stale, false)).toBe('saved')
    expect(stale.runners!.map(r => [r.id, r.host_key]).sort()).toEqual([['r1', NEW], ['r2', BUILD.host_key]])
    expect(stale.retired).toEqual({ [STUDIO.host_key]: 900 })
    expect((await openCopy(vaultKey, ACCOUNT, passkey.id, kept.sealed))!.retired).toEqual({ [STUDIO.host_key]: 900 })
  })

  it('keeps a runner another browser took back, though this one’s time for that key is older', async () => {
    const passkey = await softPasskey()
    const { vaultKey } = await deriveKeys(PRF)
    const device = rotated(passkey)
    const back: Device = { ...device, ...taking(device, [STUDIO], merge, 2000, true) }
    let kept = await sealedFor(passkey, back)
    // Holds the key from the first time, and knows it was replaced.
    const here: Device = { ...deviceWith(passkey, [STUDIO, BUILD], { [pinKey('r1', STUDIO.host_key)]: 100 }), retired: { [STUDIO.host_key]: 900 } }
    const call = async (route: string, body: unknown) => {
      if (route === 'web/vault') return { status: 200, body: { vaults: [kept] } }
      kept = { ...kept, sealed: (body as { sealed: string }).sealed }
      return { status: 200, body: {} }
    }
    expect(await syncCopy(call, vaultKey, here, false)).toBe('saved')
    expect(here.runners!.map(r => [r.id, r.host_key]).sort()).toEqual([['r1', STUDIO.host_key], ['r2', BUILD.host_key]])
    expect(here.pinnedAt![pinKey('r1', STUDIO.host_key)]).toBe(2000)
  })

  it('keeps only the newest, so a statement stays within the relay’s size', () => {
    const many = Object.fromEntries(Array.from({ length: RETIRED_MAX + 3 }, (_, i) => [`SHA256:k${i}`, i]))
    const kept = together(many, { 'SHA256:k0': 9000 })!
    expect(Object.keys(kept)).toHaveLength(RETIRED_MAX)
    expect(kept['SHA256:k0']).toBe(9000)
    expect(kept['SHA256:k1']).toBeUndefined()
  })
})
