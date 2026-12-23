// The first session key on a runner `farcooler join` added (ov-2036): what
// They Match signs for it, and how long the page waits for the runner.

import { describe, expect, it } from 'vitest'

import type { Device, Signed } from '../src/client/device'
import { approvalSession, askForKey, JOIN_SESSION, keepKey, letInBy } from '../src/client/join-session'
import { type SessionKey, SessionKeys } from '../src/client/session-key'
import { b64url } from '../src/client/vault'
import { vouch } from '../src/client/vouch'

const RUNNER = { id: 'r1', label: 'studio', user: 'owner', host_key: 'SHA256:studio', token: '', why: '' }
const CEREMONY = 'c'.repeat(32)
const sha = async (text: string) => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))

function keys() {
  const kept = new Map<string, SessionKey>()
  return {
    kept,
    keys: new SessionKeys({
      store: { get: async id => kept.get(id), put: async (id, key) => void kept.set(id, key), remove: async id => void kept.delete(id) },
      line: point => `line-${point.length}`, fingerprint: line => `SHA256:${line}`, label: () => 'Chrome on Mac', now: () => 1000, log() {},
      verify: async () => { throw new Error('asked') },
    }),
  }
}

describe('the request They Match signs', () => {
  it('goes in the pin statement by its hash, with the person verified, and is kept once the runner enrolled it', async () => {
    const { keys: own, kept } = keys()
    const device: Device = { account: 'me', passkey: { id: Uint8Array.of(1), spki: Uint8Array.of(2) }, runners: [RUNNER] }
    const holder = { device, keyLine: 'passkey-1' }
    const asking = askForKey(own, CEREMONY, RUNNER)
    const asked: boolean[] = []
    const answer = { authenticatorData: Uint8Array.of(1).buffer, clientDataJSON: Uint8Array.of(2).buffer, signature: Uint8Array.of(3).buffer } as Signed
    const sign = vouch({ device }, device, 'app.farcooler.com', async (_, _challenge, verify) => (asked.push(verify), answer), async () => ({ status: 200, body: { pins: [] } }), asking)
    const vouched = (await sign())!
    expect(asked).toEqual([true])
    const { request, key } = await asking
    expect(JSON.parse(request)).toEqual({ v: JOIN_SESSION, ceremony: CEREMONY, host_key: RUNNER.host_key, key: key.line, label: 'Chrome on Mac', notify_key: key.notifyPoint })
    expect(vouched.prepared.statement.session).toBe(await sha(request))
    expect(approvalSession(await asking, vouched)).toEqual({ request, statement: vouched.prepared.text, authenticatorData: 'AQ', clientDataJSON: 'Ag', signature: 'Aw' })

    expect(await own.live(holder, 'r1')).toBeNull()
    await keepKey(own, holder, await asking, 5000)
    const live = await own.live(holder, 'r1')
    expect(live).toMatchObject({ account: 'me', passkey: 'passkey-1', line: key.line, fingerprint: `SHA256:${key.line}`, expiresAt: 5000 })
    expect(live!.key.extractable).toBe(false)
    // A person who signed out meanwhile keeps none.
    kept.clear()
    await own.keep({ ...holder, signingOut: true }, 'r1', key, 5000)
    expect(kept.size).toBe(0)
  })

  it('is left out of a statement that asks for no key', async () => {
    const device: Device = { account: 'me', passkey: { id: Uint8Array.of(1), spki: Uint8Array.of(2) }, runners: [RUNNER] }
    const asked: boolean[] = []
    const sign = vouch({ device }, device, 'rp', async (_, _challenge, verify) => (asked.push(verify), { authenticatorData: new ArrayBuffer(1), clientDataJSON: new ArrayBuffer(1), signature: new ArrayBuffer(1) }), async () => ({ status: 200, body: { pins: [] } }))
    expect('session' in (await sign())!.prepared.statement).toBe(false)
    expect(asked).toEqual([false])
  })
})

describe('waiting for the runner to let this browser in', () => {
  /// `says` answers each ask by its time.
  async function wait(says: (at: number) => { status: number; body?: any }) {
    let at = 0
    const ends = await letInBy({ call: async (route, body) => {
      expect([route, body]).toEqual(['join/state', { ceremony: CEREMONY }])
      return { body: null, ...says(at) }
    }, now: () => at, sleep: async ms => void (at += ms) }, CEREMONY)
    return { ends, at }
  }
  const state = (word: string, sessionExpiresAt: number | null = null) => ({ status: 200, body: { state: word, sessionExpiresAt } })

  it('ends when the runner says so, with its session key’s end', async () => {
    expect(await wait(at => state(at < 2000 ? 'waiting' : 'let_in', at < 2000 ? null : 9000))).toEqual({ ends: 9000, at: 2100 })
    expect((await wait(() => state('let_in'))).ends).toBeNull()
  })

  it('goes on soon with a runner or a relay that never says', async () => {
    const quiet = await wait(at => state(at < 1000 ? 'waiting' : 'registered'))
    expect(quiet.ends).toBeNull()
    expect(quiet.at).toBeLessThan(6000)
    const unknown = await wait(() => ({ status: 404 }))
    expect(unknown.ends).toBeNull()
    expect(unknown.at).toBeLessThan(5000)
  })

  it('rides out a relay that misses an ask, and gives up on a command that never takes the approval', async () => {
    expect((await wait(at => (at < 1500 ? { status: 429 } : state('let_in', 7)))).ends).toBe(7)
    const gone = await wait(() => state('waiting'))
    expect(gone.ends).toBeNull()
    expect(gone.at).toBeLessThan(22_000)
  })
})
