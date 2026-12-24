/// This browser's session keys (ov-1899): which login each connection is
/// offered, and when a touch makes a new key. The crypto is the runtime's own.
import { describe, expect, it, vi } from 'vitest'
import type { Signed } from '../src/client/device'
import { LATE } from '../src/client/passkey-prompt'
import { RunnerDialer } from '../src/client/runner-dial'
import { ENDED_LIMIT, type Holder, keyEnded, type KeyStore, type SessionKey, SessionKeys, type SessionSigner } from '../src/client/session-key'
import type { RunnerConn } from '../src/client/tunnel'

const DAY = 24 * 60 * 60 * 1000
const target = { id: 'r1', label: 'studio', host_key: 'host-1' }

/// A runner that takes the keys it enrolled, as sshd and the daemon do.
function setup({ takes = true } = {}) {
  const kept = new Map<string, SessionKey>()
  const store: KeyStore = {
    get: async id => kept.get(id),
    put: async (id, key) => void kept.set(id, key),
    remove: async id => void kept.delete(id),
  }
  const at = { now: 1_000_000 }
  const log = vi.fn()
  const on = new Map<string, Uint8Array>()
  const asks: { line: string; replaces: string; notifyKey?: string }[] = []
  let made = 0
  const points = new Map<string, Uint8Array>()
  /// The person-verified prompts asked, each the challenge it signed.
  const verified: Uint8Array[] = []
  const verify = async (challenge: Uint8Array) => { verified.push(challenge); return { uv: true } as unknown as Signed }
  const tab = () => new SessionKeys({
    fingerprint: line => `SHA256:${line}`,
    store, log, label: () => 'Chrome on Mac', now: () => at.now, verify,
    line: point => { const line = `key-${++made}`; points.set(line, point); return line },
  })
  const holder: Holder = { device: { account: 'me' }, keyLine: 'passkey-1' }
  let touches = 0
  /// Whether the authenticator verifies the person when the sign-in asks it to.
  const authenticator = { verifies: false }
  /// What each touch was asked: to verify the person or not.
  const askedToVerify: (boolean | undefined)[] = []
  const touch = async (_: Uint8Array, verify?: boolean) => {
    touches++
    askedToVerify.push(verify)
    return { uv: !!verify && authenticator.verifies } as unknown as Signed
  }
  const enrollment = { before: async () => {} }
  const connect = async (assert: (c: Uint8Array) => Promise<Signed>, sessionKey?: SessionSigner, enrolls?: string) => {
    const { line, sign } = sessionKey ?? {}
    const login = crypto.getRandomValues(new Uint8Array(32))
    let byPasskey = true
    if (line && sign && on.has(line)) {
      const point = await crypto.subtle.importKey('raw', on.get(line)! as Uint8Array<ArrayBuffer>, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'])
      byPasskey = !await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, point, await sign(login), login)
    }
    if (byPasskey) await assert(login)
    return {
      byPasskey, takesSessionKeys: takes,
      enrollSessionKey: async (asked: string, label: string, replaces: string, keyA: string, hostKey: string, signWith: (c: Uint8Array) => Promise<Signed>, login: Signed | null, notifyKey?: string) => {
        if (!byPasskey) throw new Error('refused')
        // The login, when it verified the person (ov-1968); else the runner's
        // own challenge, signed by the passkey with the person verified
        // (ov-1948): never a touch alone.
        expect([keyA, hostKey]).toEqual(['passkey-1', 'host-1'])
        if (!(login as unknown as { uv?: boolean } | null)?.uv) {
          const signed = (await signWith(new Uint8Array([asks.length]))) as unknown as { uv?: boolean }
          if (!signed.uv) throw new Error('step_up_failed')
        }
        // The login stands only for the key it named (ov-2148).
        expect(asked).toBe(enrolls)
        await enrollment.before()
        expect(label).toBe('Chrome on Mac')
        asks.push({ line: asked, replaces, notifyKey })
        if (replaces) on.delete(replaces)
        on.set(asked, points.get(asked)!)
        return JSON.stringify({ fingerprint: asked, expiresAt: at.now + 7 * DAY })
      },
    }
  }
  return { tab, keys: tab(), holder, kept, at, on, asks, log, touch, connect, enrollment, touches: () => touches, verified, authenticator, askedToVerify }
}

/// Signs in and lets the enrollment behind it finish.
async function signIn(s: ReturnType<typeof setup>, keys = s.keys, connect: any = s.connect) {
  const before = s.asks.length
  const runner = await keys.signIn(s.holder, target, s.touch, connect)
  if (runner.byPasskey && runner.takesSessionKeys) await vi.waitFor(() => expect(s.asks.length + s.log.mock.calls.length).toBeGreaterThan(before))
  await new Promise(done => setTimeout(done, 5))
  return runner
}

describe('a session key', () => {
  // What walk-device's "a key the runner says expired cost N touches" counts, every passkey prompt, checked where
  // the landing gate runs it (ov-1968: ov-1948 made it two, and only that walk, which runs after landing, saw).
  it('costs one passkey prompt in all, the sign-in, when that verified the person (ov-1968)', async () => {
    const s = setup()
    s.authenticator.verifies = true
    const prompts = () => s.touches() + s.verified.length
    await signIn(s)
    expect(prompts()).toBe(1)
    expect(s.askedToVerify).toEqual([true])
    expect(s.asks).toHaveLength(1)
    // Expired as this browser sees it.
    s.at.now += 7 * DAY
    await signIn(s)
    expect(prompts()).toBe(2)
    expect(s.asks[1].replaces).toBe('key-1')
    // Refused by the runner (expired there, or revoked): the passkey on the same connection.
    s.on.clear()
    expect((await signIn(s)).byPasskey).toBe(true)
    expect(prompts()).toBe(3)
    expect(s.asks[2].replaces).toBe('key-2')
    // And the renewed key signs in with none.
    expect((await signIn(s)).byPasskey).toBe(false)
    expect(prompts()).toBe(3)
  })

  it('asks again over the request when the sign-in verified nobody (ov-1948)', async () => {
    const s = setup()
    await signIn(s)
    expect(s.askedToVerify).toEqual([true])
    expect(s.verified).toHaveLength(1)
    expect(s.asks).toHaveLength(1)
  })

  it('follows one touch, and signs in with none until it expires', async () => {
    const s = setup()
    await signIn(s)
    expect(s.touches()).toBe(1)
    expect((s.kept.get('r1')!.key as CryptoKey).extractable).toBe(false)
    // This page again, and a reload of it.
    await signIn(s)
    await signIn(s, s.tab())
    expect(s.touches()).toBe(1)
    expect(await s.keys.live(s.holder, 'r1')).not.toBeNull()
    s.at.now += 7 * DAY
    expect(await s.keys.live(s.holder, 'r1')).toBeNull()
    await signIn(s)
    expect(s.touches()).toBe(2)
    expect(s.asks[1].replaces).toBe('key-1')
    await signIn(s)
    expect(s.touches()).toBe(2)
  })

  // ov-1926: what a Web Push is about is sealed to it, and only this browser's worker can open that.
  it('comes with a notice key of its own, which no script can read out', async () => {
    const s = setup()
    await signIn(s)
    const kept = s.kept.get('r1')! as { notify?: CryptoKey; notifyPoint?: string }
    expect(kept.notify).toMatchObject({ extractable: false, type: 'private', algorithm: { name: 'ECDH', namedCurve: 'P-256' } })
    expect(kept.notify!.usages).toEqual(['deriveBits'])
    expect(s.asks[0].notifyKey).toMatch(/^[A-Za-z0-9_-]{87}$/)
    expect(kept.notifyPoint).toBe(s.asks[0].notifyKey)
    await expect(crypto.subtle.exportKey('jwk', kept.notify!)).rejects.toThrow()
    // A renewal makes a new one with the new session key.
    s.on.clear()
    await signIn(s)
    expect(s.asks[1].notifyKey).not.toBe(s.asks[0].notifyKey)
  })

  it('that the runner refuses costs one touch, which replaces it', async () => {
    const s = setup()
    await signIn(s)
    s.on.clear()
    expect((await signIn(s)).byPasskey).toBe(true)
    expect(s.touches()).toBe(2)
    expect(s.asks[1].replaces).toBe('key-1')
    expect((await signIn(s)).byPasskey).toBe(false)
  })

  it('is never used for another account or another passkey', async () => {
    const s = setup()
    await signIn(s)
    expect(await s.keys.live({ device: { account: 'you' }, keyLine: 'passkey-1' }, 'r1')).toBeNull()
    expect(await s.keys.live({ device: { account: 'me' }, keyLine: 'passkey-2' }, 'r1')).toBeNull()
    expect(await s.keys.live(s.holder, 'r2')).toBeNull()
  })

  it('is not asked of a runner that takes none', async () => {
    const s = setup({ takes: false })
    await signIn(s)
    await signIn(s)
    expect(s.touches()).toBe(2)
    expect(s.asks).toEqual([])
  })

  it('is left out after the runner twice ended what it signed in, and a quiet tunnel is not that', async () => {
    const s = setup()
    await signIn(s)
    const ends = (word: string) => async (_: unknown, sessionKey?: SessionSigner) => {
      if (sessionKey) await sessionKey.sign(new Uint8Array(1))
      throw new Error(word)
    }
    for (let i = 0; i < 4; i++) await expect(signIn(s, s.keys, ends('no_answer'))).rejects.toThrow('no_answer')
    expect(await s.keys.live(s.holder, 'r1')).not.toBeNull()
    await expect(signIn(s, s.keys, ends('closed'))).rejects.toThrow('closed')
    expect(await s.keys.live(s.holder, 'r1')).not.toBeNull()
    await expect(signIn(s, s.keys, ends('closed'))).rejects.toThrow('closed')
    expect(await s.keys.live(s.holder, 'r1')).toBeNull()
    // The passkey gets in, and its new key is used again.
    await signIn(s)
    expect(s.asks[1].replaces).toBe('key-1')
    expect((await signIn(s)).byPasskey).toBe(false)
  })

  // ov-2144: sshd takes an idle key, and the daemon ends the login it signed and takes its line out. The runner in
  // front and those beside it both sign in through `RunnerDialer.open`.
  const opening = (s: ReturnType<typeof setup>, over: (assert: any, sessionKey?: SessionSigner, enrolls?: string) => Promise<any>) => {
    const dialed: { close: ReturnType<typeof vi.fn> }[] = []
    const dialer = new RunnerDialer({
      call: async route => ({ status: 200, body: route === 'directory/me' ? { teams: [{ id: 't', role: 'admin' }], devices: [{ id: 'd', keyAFingerprint: 'mine', state: 'trusted' }] } : { runners: [{ id: 'a', name: 'studio', access: [{ user: 'me' }] }] } }),
      dial: async () => { const conn = { close: vi.fn() }; dialed.push(conn); return conn as unknown as RunnerConn },
      reach: async () => {}, fingerprint: () => 'mine',
      memory: { get: () => null, set: () => {}, remove: () => {} },
    }, 'me', () => 'passkey-1')
    return { dialed, open: () => dialer.open(target, () => signIn(s, s.keys, over)) }
  }
  /// A login, which the daemon ends when the key signed it, `removing` the line that many logins later.
  const idle = (s: ReturnType<typeof setup>, removing: number, word = 'exec_failed') => async (assert: any, sessionKey?: SessionSigner, enrolls?: string) => {
    const runner = await s.connect(assert, sessionKey, enrolls)
    if (runner.byPasskey) return runner
    if (removing-- <= 0) s.on.clear()
    throw new Error(word)
  }

  it('that went idle is asked its passkey at once, on a connection of its own, however soon the line goes', async () => {
    for (const [removing, dials] of [[0, 2], [1, 3], [9, 3]]) {
      const s = setup()
      await signIn(s)
      const { dialed, open } = opening(s, idle(s, removing!))
      expect((await open()).value.byPasskey).toBe(true)
      expect([dialed.length, s.touches()]).toEqual([dials, 2])
      expect(dialed.map(c => c.close.mock.calls.length)).toEqual([...Array(dials! - 1).fill(1), 0])
      expect(s.asks[1].replaces).toBe('key-1')
      // And the renewed key signs in with no touch.
      expect((await signIn(s)).byPasskey).toBe(false)
    }
  })

  it('is not signed in with again by itself when the passkey was asked, or the runner answered or went quiet', async () => {
    const s = setup()
    await signIn(s)
    for (const word of ['no_answer', 'runner_too_old', 'timed_out']) {
      const { dialed, open } = opening(s, idle(s, 9, word))
      await expect(open()).rejects.toThrow(word)
      expect(dialed.length).toBe(1)
    }
    const fresh = setup()
    const { dialed, open } = opening(fresh, async assert => { await assert(new Uint8Array(1)); throw new Error('exec_failed') })
    await expect(open()).rejects.toThrow('exec_failed')
    expect([dialed.length, fresh.touches()]).toEqual([1, 1])
  })

  it('is said to have ended only as often as it is offered, so signing in again ends', async () => {
    const s = setup()
    await signIn(s)
    let ended = 0
    for (;;) {
      const e = await signIn(s, s.keys, async (_: unknown, sessionKey?: SessionSigner) => { await sessionKey?.sign(new Uint8Array(1)); throw new Error('closed') }).catch(e => e)
      if (!keyEnded(e)) break
      ended++
    }
    expect(ended).toBe(ENDED_LIMIT)
  })

  it('is still offered after a touch that came too late, and the touch that gets in replaces it', async () => {
    const s = setup()
    await signIn(s)
    s.on.clear()
    const late = async (assert: (c: Uint8Array) => Promise<Signed>, sessionKey?: SessionSigner) => {
      await sessionKey!.sign(new Uint8Array(1))
      await assert(new Uint8Array(1))
      throw new Error(LATE)
    }
    for (let i = 0; i < 3; i++) await expect(signIn(s, s.keys, late)).rejects.toThrow(LATE)
    expect(s.asks.length).toBe(1)
    expect(await s.keys.live(s.holder, 'r1')).not.toBeNull()
    await signIn(s)
    expect(s.asks[1].replaces).toBe('key-1')
    expect((await signIn(s)).byPasskey).toBe(false)
  })

  it('is enrolled only with a prompt that verifies the person, once per key (ov-1948)', async () => {
    const s = setup()
    await signIn(s)
    expect(s.verified.length).toBe(1)
    expect(s.kept.size).toBe(1)
    // A login with the key asks nothing more.
    await signIn(s)
    expect(s.verified.length).toBe(1)
  })

  it('is not kept when the person declines to verify, and the login stands', async () => {
    const s = setup()
    const declining = new SessionKeys({
    fingerprint: line => `SHA256:${line}`,
      store: { get: async () => undefined, put: async () => { throw new Error('kept a key nobody verified') }, remove: async () => {} },
      line: () => 'key-x', label: () => 'Chrome on Mac', now: () => 0, log: s.log,
      verify: async () => { throw new Error('declined') },
    })
    const runner = await declining.signIn(s.holder, target, s.touch, s.connect)
    expect(runner.byPasskey).toBe(true)
    await vi.waitFor(() => expect(s.log).toHaveBeenCalledWith('session-key-not-enrolled:declined'))
    expect(s.asks.length).toBe(0)
  })

  it('is not enrolled over a login another tab made, whose touch enrolls it', async () => {
    const s = setup()
    const enrollSessionKey = vi.fn()
    await s.keys.signIn(s.holder, target, s.touch, async () => ({ takesSessionKeys: true, enrollSessionKey }))
    await new Promise(done => setTimeout(done, 20))
    expect(enrollSessionKey).not.toHaveBeenCalled()
  })

  it('made by another tab meanwhile is kept', async () => {
    const s = setup()
    const other = s.tab()
    // Both tabs touched the passkey; the other one's key landed first.
    const connect = async (...args: Parameters<typeof s.connect>) => {
      const runner = await s.connect(...args)
      await signIn(s, other)
      return runner
    }
    await s.keys.signIn(s.holder, target, s.touch, connect)
    await new Promise(done => setTimeout(done, 20))
    expect(s.asks.length).toBe(1)
    expect(s.kept.get('r1')!.fingerprint).toBe('key-2')
  })

  it('made while signing out is not kept', async () => {
    const s = setup()
    s.enrollment.before = async () => { s.holder.signingOut = true }
    await signIn(s)
    expect(s.kept.size).toBe(0)
  })

  it('revoked here is forgotten, and another browser’s is not mistaken for it', async () => {
    const s = setup()
    await signIn(s)
    expect(await s.keys.here(s.holder, 'r1', 'key-1')).toBe(true)
    await s.keys.revoked(s.holder, 'r1', 'someone-else')
    expect(s.kept.size).toBe(1)
    await s.keys.revoked(s.holder, 'r1', 'key-1')
    expect(s.kept.size).toBe(0)
  })

  it('costs a touch, not the connection, when this browser can keep nothing', async () => {
    const s = setup()
    const broken = new SessionKeys({
    fingerprint: line => `SHA256:${line}`,
      store: { get: async () => { throw new Error('blocked') }, put: async () => { throw new Error('blocked') }, remove: async () => {} },
      line: () => 'key-x', label: () => 'Chrome on Mac', now: () => 0, log: s.log, verify: async () => ({}) as Signed,
    })
    expect((await broken.signIn(s.holder, target, s.touch, s.connect)).byPasskey).toBe(true)
    expect(s.touches()).toBe(1)
  })
})
