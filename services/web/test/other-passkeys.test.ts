// A sign-in prompt names every passkey the account's runners admit (ov-1911,
// src/client/other-passkeys.ts), so iOS shows the one its manager holds rather
// than "no passkeys saved" for an id it doesn't have.

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Device, Passkey } from '../src/client/device'

const RP = 'app.example'
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const sha = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>))
const utf8 = (t: string) => new TextEncoder().encode(t)

/// A P-256 passkey in software, signing what an authenticator signs.
async function soft(id: number) {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const spki = new Uint8Array((await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer)
  const sign = async (challenge: Uint8Array) => {
    const auth = new Uint8Array(37)
    auth.set(await sha(utf8(RP)))
    auth[32] = 1
    const client = utf8(JSON.stringify({ type: 'webauthn.get', challenge: b64(challenge), origin: `https://${RP}`, crossOrigin: false }))
    const message = new Uint8Array(69)
    message.set(auth)
    message.set(await sha(client), 37)
    const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, message))
    const int = (v: Uint8Array) => {
      let i = 0
      while (i < v.length - 1 && v[i] === 0 && !(v[i + 1] & 0x80)) i++
      const t = v.subarray(i)
      const body = t[0] & 0x80 ? Uint8Array.of(0, ...t) : t
      return Uint8Array.of(0x02, body.length, ...body)
    }
    const r = int(raw.subarray(0, 32))
    const q = int(raw.subarray(32))
    return { authenticatorData: auth.buffer, clientDataJSON: client.buffer as ArrayBuffer, signature: Uint8Array.of(0x30, r.length + q.length, ...r, ...q).buffer as ArrayBuffer }
  }
  return { passkey: { id: new Uint8Array([id]), spki } as Passkey, sign }
}
const lineOf = (spki: Uint8Array) => `sk-ecdsa-sha2-nistp256@openssh.com ${b64(spki)} farcooler-web`
const pin = (p: Passkey) => ({ id: 'x', credential: b64(p.id), statement: JSON.stringify({ credential: b64(p.id), spki: b64(p.spki) }), authenticatorData: '', clientDataJSON: '', signature: '' })
let own: Passkey, newer: Passkey, revoked: Passkey, signers: Record<number, (c: Uint8Array) => Promise<{ authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer; signature: ArrayBuffer }>>
let devices: { keyA: string; state: string }[]

let asked: Uint8Array[][]
let answerWith: Uint8Array
let forged: boolean
let refuse: boolean
let tapped: boolean
let mod: typeof import('../src/client/other-passkeys')
let device: typeof import('../src/client/device')

beforeEach(async () => {
  const [a, b, c] = [await soft(1), await soft(2), await soft(3)]
  ;[own, newer, revoked] = [a.passkey, b.passkey, c.passkey]
  signers = { 1: a.sign, 2: b.sign, 3: c.sign }
  devices = [
    { keyA: lineOf(own.spki), state: 'confirmed' },
    { keyA: lineOf(newer.spki), state: 'confirmed' },
    { keyA: lineOf(revoked.spki), state: 'revoked' },
  ]
  asked = []
  forged = false
  refuse = false
  tapped = true
  answerWith = own.id
  const session = new Map<string, string>()
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) })
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal('navigator', {
    userActivation: { get isActive() { return tapped } },
    credentials: {
      get: async ({ publicKey: o }: { publicKey: PublicKeyCredentialRequestOptions }) => {
        asked.push((o.allowCredentials ?? []).map(c => new Uint8Array(c.id as ArrayBuffer)))
        if (refuse) throw new DOMException('refused', 'NotAllowedError')
        const response = await (forged ? signers[1] : signers[answerWith[0]])(new Uint8Array(o.challenge as ArrayBuffer))
        return { rawId: answerWith.buffer, response }
      },
    },
  })
  vi.resetModules()
  mod = await import('../src/client/other-passkeys')
  device = await import('../src/client/device')
  mod.setAlsoAllowed({ passkeys: mod.admittedOthers([pin(own), pin(newer), pin(revoked)], devices, own, lineOf) })
  return () => vi.unstubAllGlobals()
})

describe('the prompt a sign-in makes', () => {
  it('names this browser’s passkey and every other one the account admits, not a revoked one', async () => {
    await device.assertWith(own, RP, new Uint8Array(1))
    expect(asked).toEqual([[own.id, newer.id]])
  })

  it('ends a sign-in answered by another passkey, which this browser then uses', async () => {
    answerWith = newer.id
    const error = await device.assertWith(own, RP, new Uint8Array(1)).catch((e: Error) => e)
    expect(error).toBeInstanceOf(mod.SwitchedPasskey)
    expect((error as Error).message).toBe('passkey_switched')
    const session = { device: { account: 'a', passkey: own, prfUv: true } as Device, keyLine: lineOf(own.spki), vault: {} }
    const save = vi.fn(async () => {})
    await mod.adopt(session, (error as InstanceType<typeof mod.SwitchedPasskey>).passkey, lineOf, save)
    expect(session.device.passkey).toEqual(newer)
    expect(session.keyLine).toBe(lineOf(newer.spki))
    expect(session.vault).toBeUndefined()
    expect(save).toHaveBeenCalledOnce()
    await device.assertWith(newer, RP, new Uint8Array(1))
    expect(asked[1]).toEqual([newer.id, own.id])
  })

  it('does not adopt a key the relay named for a credential that can’t sign for it', async () => {
    // The relay pairs the real credential id with a key it holds: the answer is
    // signed by another key than the one named, so it is refused, not adopted.
    const forgedKey = await soft(9)
    const lie = { ...newer, spki: forgedKey.passkey.spki }
    const lying = [{ keyA: lineOf(own.spki), state: 'confirmed' }, { keyA: lineOf(lie.spki), state: 'confirmed' }]
    mod.setAlsoAllowed({ passkeys: mod.admittedOthers([pin(own), pin(lie)], lying, own, lineOf) })
    expect(mod.alsoAllowed().passkeys).toEqual([lie])
    answerWith = newer.id
    const error = await device.assertWith(own, RP, new Uint8Array(1)).catch((e: Error) => e)
    expect(error).not.toBeInstanceOf(mod.SwitchedPasskey)
    expect((error as Error).message).toBe('failed')
  })

  it('after a refused prompt names no ids, so the browser lists every passkey its managers hold', async () => {
    // iOS shows "no passkeys saved" for a list of ids its manager didn't register; the person cancels.
    refuse = true
    const refused = await device.assertWith(own, RP, new Uint8Array(1)).catch((e: Error) => e)
    expect((refused as Error).message).toBe('declined')
    refuse = false
    asked.length = 0
    // The open prompt shows what the manager registered: here, another passkey the account admits.
    answerWith = newer.id
    const error = await device.assertWith(own, RP, new Uint8Array(1)).catch((e: Error) => e)
    expect(asked).toEqual([[]])
    expect(error).toBeInstanceOf(mod.SwitchedPasskey)
    // Asked once: the next prompt names the ids again.
    answerWith = own.id
    await device.assertWith(own, RP, new Uint8Array(1))
    expect(asked[1]).toEqual([own.id, newer.id])
  })

  it('a refusal nobody tapped (an instant, automatic one) leaves the next prompt naming the ids', async () => {
    tapped = false
    refuse = true
    const refused = await device.assertWith(own, RP, new Uint8Array(1)).catch((e: Error) => e)
    expect((refused as Error).message).toBe('declined')
    refuse = false
    asked.length = 0
    await device.assertWith(own, RP, new Uint8Array(1))
    expect(asked).toEqual([[own.id, newer.id]])
  })

  it('refuses an open prompt answered by a passkey the account does not admit', async () => {
    refuse = true
    await device.assertWith(own, RP, new Uint8Array(1)).catch(() => {})
    refuse = false
    answerWith = revoked.id
    const error = await device.assertWith(own, RP, new Uint8Array(1)).catch((e: Error) => e)
    expect((error as Error).message).toBe('failed')
  })
})
