// A sign-in prompt names every passkey the account's runners admit (ov-1911,
// src/client/other-passkeys.ts), so iOS shows the one its manager holds rather
// than "no passkeys saved" for an id it doesn't have.

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Device, Passkey } from '../src/client/device'

const own: Passkey = { id: new Uint8Array([1]), spki: new Uint8Array([11]) }
const newer: Passkey = { id: new Uint8Array([2]), spki: new Uint8Array([12]) }
const revoked: Passkey = { id: new Uint8Array([3]), spki: new Uint8Array([13]) }
const lineOf = (spki: Uint8Array) => `sk-ecdsa-sha2-nistp256@openssh.com K${spki[0]} farcooler-web`
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
const pin = (p: Passkey) => ({ id: 'x', credential: b64(p.id), statement: JSON.stringify({ credential: b64(p.id), spki: b64(p.spki) }), authenticatorData: '', clientDataJSON: '', signature: '' })
const devices = [
  { keyA: lineOf(own.spki), state: 'confirmed' },
  { keyA: lineOf(newer.spki), state: 'confirmed' },
  { keyA: lineOf(revoked.spki), state: 'revoked' },
]

let asked: Uint8Array[][]
let answerWith: Uint8Array
let mod: typeof import('../src/client/other-passkeys')
let device: typeof import('../src/client/device')

beforeEach(async () => {
  asked = []
  answerWith = own.id
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  vi.stubGlobal('navigator', {
    userActivation: { isActive: true },
    credentials: {
      get: async ({ publicKey: o }: { publicKey: PublicKeyCredentialRequestOptions }) => {
        asked.push((o.allowCredentials ?? []).map(c => new Uint8Array(c.id as ArrayBuffer)))
        return { rawId: answerWith.buffer, response: { authenticatorData: new ArrayBuffer(37), clientDataJSON: new ArrayBuffer(2), signature: new ArrayBuffer(2) } }
      },
    },
  })
  vi.resetModules()
  mod = await import('../src/client/other-passkeys')
  device = await import('../src/client/device')
  mod.alsoAllowed.passkeys = mod.admittedOthers([pin(own), pin(newer), pin(revoked)], devices, own, lineOf)
  return () => vi.unstubAllGlobals()
})

describe('the prompt a sign-in makes', () => {
  it('names this browser’s passkey and every other one the account admits, not a revoked one', async () => {
    await device.assertWith(own, 'app.example', new Uint8Array(1))
    expect(asked).toEqual([[own.id, newer.id]])
  })

  it('ends a sign-in answered by another passkey, which this browser then uses', async () => {
    answerWith = newer.id
    const error = await device.assertWith(own, 'app.example', new Uint8Array(1)).catch((e: Error) => e)
    expect(error).toBeInstanceOf(mod.SwitchedPasskey)
    expect((error as Error).message).toBe('passkey_switched')
    const session = { device: { account: 'a', passkey: own, prfUv: true } as Device, keyLine: lineOf(own.spki), vault: {} }
    const save = vi.fn(async () => {})
    await mod.adopt(session, (error as InstanceType<typeof mod.SwitchedPasskey>).passkey, lineOf, save)
    expect(session.device.passkey).toEqual(newer)
    expect(session.keyLine).toBe(lineOf(newer.spki))
    expect(session.vault).toBeUndefined()
    expect(save).toHaveBeenCalledOnce()
    await device.assertWith(newer, 'app.example', new Uint8Array(1))
    expect(asked[1]).toEqual([newer.id, own.id])
  })
})
