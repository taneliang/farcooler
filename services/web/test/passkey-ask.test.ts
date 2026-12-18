// A sign-in whose prompt was refused is asked again more plainly (ov-1903,
// src/client/passkey-ask.ts), against passkey managers that trip on one part
// of what the page asks.

import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { Passkey } from '../src/client/device'

const passkey: Passkey = { id: new Uint8Array([1]), spki: new Uint8Array() }
const answer = { rawId: new Uint8Array([1]).buffer, response: { authenticatorData: new ArrayBuffer(37), clientDataJSON: new ArrayBuffer(2), signature: new ArrayBuffer(2) } }

let asked: string[]
let trips: (o: PublicKeyCredentialRequestOptions) => boolean
let isActive: boolean
let sign: () => Promise<string>
let device: typeof import('../src/client/device')

/// The page, loaded again: what it keeps in memory is gone.
async function load() {
  vi.resetModules()
  device = await import('../src/client/device')
  sign = () => device.assertWith(passkey, 'app.example', new Uint8Array(1)).then(() => 'signed', (e: Error) => e.message)
}

beforeEach(async () => {
  asked = []
  trips = () => false
  isActive = true
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) })
  vi.stubGlobal('navigator', {
    get userActivation() { return { isActive } },
    credentials: {
      get: async ({ publicKey: o }: { publicKey: PublicKeyCredentialRequestOptions }) => {
        asked.push(`${o.userVerification}${o.extensions?.prf ? ' prf' : ''}`)
        if (trips(o)) throw new DOMException('', 'NotAllowedError')
        return answer
      },
    },
  })
  await load()
  return () => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

describe('a sign-in prompt', () => {
  it('asks for PRF each time while that works', async () => {
    expect([await sign(), await sign()]).toEqual(['signed', 'signed'])
    expect(asked).toEqual(['discouraged prf', 'discouraged prf'])
  })

  it('drops PRF after a refusal, and signs where a manager trips on it', async () => {
    trips = o => !!o.extensions?.prf
    expect([await sign(), await sign(), await sign()]).toEqual(['declined', 'signed', 'signed'])
    expect(asked).toEqual(['discouraged prf', 'discouraged', 'discouraged'])
  })

  it('then asks for verification as most sites do', async () => {
    trips = o => o.userVerification === 'discouraged'
    expect([await sign(), await sign(), await sign()]).toEqual(['declined', 'declined', 'signed'])
    expect(asked.at(-1)).toBe('preferred')
  })

  it('starts over when the plainest is refused too', async () => {
    trips = () => true
    for (let i = 0; i < 4; i++) await sign()
    expect(asked).toEqual(['discouraged prf', 'discouraged', 'preferred', 'discouraged prf'])
  })

  it('keeps what worked across a reload for a week, then asks for PRF again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    trips = o => !!o.extensions?.prf
    await sign()
    await sign()
    await load()
    expect(await sign()).toBe('signed')
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60 * 1000)
    await load()
    await sign()
    expect(asked).toEqual(['discouraged prf', 'discouraged', 'discouraged', 'discouraged prf'])
  })

  it('still drops PRF when the page moved to another runner in between', async () => {
    trips = o => !!o.extensions?.prf
    await sign()
    ;(await import('../src/client/shell/store')).shell.reset()
    expect(await sign()).toBe('signed')
    expect(asked).toEqual(['discouraged prf', 'discouraged'])
  })

  it('learns nothing from a browser that only wanted a tap', async () => {
    trips = () => !isActive
    isActive = false
    expect(await sign()).toBe('declined')
    isActive = true
    expect(await sign()).toBe('signed')
    expect(asked).toEqual(['discouraged prf', 'discouraged prf'])
  })
})

describe('bringing a browser back', () => {
  const ask = (signature: boolean) => device.askForCopy('app.example', [passkey.id], false, signature).catch(() => {})

  it('always asks for PRF when only the sealed copy can do it', async () => {
    trips = o => !!o.extensions?.prf
    await ask(false)
    await ask(false)
    expect(asked).toEqual(['discouraged prf', 'discouraged prf'])
  })

  it('drops it after a refusal when a signature is enough', async () => {
    trips = o => !!o.extensions?.prf
    await ask(true)
    await ask(true)
    expect(asked).toEqual(['discouraged prf', 'discouraged'])
  })
})
