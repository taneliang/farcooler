/// Sign Out ends this browser's session keys on their runners (ov-2144).
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Granted } from '../src/client/device'
import { EndKeys, type EndDeps, type Revokes } from '../src/client/end-keys'
import type { SessionKey } from '../src/client/session-key'

const NOW = 1_000_000
const grant = (id: string, label = id): Granted => ({ id, label, user: 'me', host_key: `host-${id}`, token: '', why: '' })

async function key(fingerprint: string, expiresAt = NOW + 1): Promise<SessionKey> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']) as CryptoKeyPair
  return { account: 'me', passkey: 'passkey-1', line: `line-${fingerprint}`, fingerprint, expiresAt, key: pair.privateKey }
}

/// A runner holding the lines of `fingerprints`.
function runner(...fingerprints: string[]) {
  const lines = new Set(fingerprints)
  const revokes: Revokes = {
    sessionKeys: async () => JSON.stringify([...lines].map(fingerprint => ({ clientId: 'web-1', fingerprint }))),
    revokeSessionKey: vi.fn(async (device: string, fingerprint: string) => {
      expect(device).toBe('web-1')
      lines.delete(fingerprint)
    }),
  }
  return { lines, revokes }
}

/// Dials `at`'s runner as crates/web does: the session key first, then, once
/// that is refused or can't sign, the passkey.
function dialing(at: Record<string, ReturnType<typeof runner>>) {
  const closed: string[] = []
  const dial = vi.fn<NonNullable<EndDeps['dial']>>(async (to, session, assert) => {
    const there = at[to.id]
    if (!there) throw new Error('runner_offline')
    const signed = there.lines.has(session.line.replace('line-', '')) && await session.sign(new Uint8Array([1])).then(() => true, () => false)
    if (!signed) await assert()
    return { runner: there.revokes, close: () => void closed.push(to.id) }
  })
  return { dial, closed }
}

const ender = (over: Partial<EndDeps>) => new EndKeys({ kept: async () => [], runners: async () => [], live: () => null, dial: null, unlisted: 'another runner', now: () => NOW, ...over })

afterEach(() => void vi.useRealTimers())

describe('Sign Out and the session keys', () => {
  it('revokes each on its runner, over the open connection or one the key signs in, and leaves other keys', async () => {
    const [front, behind] = [runner('a', 'other'), runner('b')]
    const { dial, closed } = dialing({ r2: behind })
    const kept: [string, SessionKey][] = [['r1', await key('a')], ['r2', await key('b')]]
    const missed = await ender({ kept: async () => kept, runners: async () => [grant('r1'), grant('r2')], live: id => id === 'r1' ? front.revokes : null, dial }).run()
    expect(missed).toEqual([])
    expect([...front.lines]).toEqual(['other'])
    expect([...behind.lines]).toEqual([])
    expect(dial.mock.calls.map(([to]) => to.id)).toEqual(['r2'])
    expect(closed).toEqual(['r2'])
  })

  it('names the runners it couldn’t reach, and tries those alone again with the key it read first', async () => {
    const at: Record<string, ReturnType<typeof runner>> = { r1: runner('a') }
    const { dial } = dialing(at)
    const kept = vi.fn(async (): Promise<[string, SessionKey][]> => [['r1', await key('a')], ['r2', await key('b')], ['gone', await key('c')]])
    const keys = ender({ kept, runners: async () => [grant('r1'), grant('r2', 'studio')], dial })
    expect(await keys.run()).toEqual(['studio', 'another runner'])
    at.r2 = runner('b')
    dial.mockClear()
    expect(await keys.run()).toEqual(['another runner'])
    expect(dial.mock.calls.map(([to]) => to.id)).toEqual(['r2'])
    expect([...at.r2.lines]).toEqual([])
    expect(kept).toHaveBeenCalledOnce()
  })

  it('counts a key its runner no longer has or refuses as ended, and one this browser can’t sign with as not', async () => {
    const { dial } = dialing({ r1: runner(), r2: runner('b') })
    const broken = { ...await key('b'), key: {} as CryptoKey }
    const kept = async (): Promise<[string, SessionKey][]> => [['r1', await key('a')], ['r2', broken]]
    expect(await ender({ kept, runners: async () => [grant('r1'), grant('r2')], dial }).run()).toEqual(['r2'])
    const live = runner('someone-else')
    expect(await ender({ kept: async () => [['r1', await key('a')]], live: () => live.revokes }).run()).toEqual([])
    expect(live.revokes.revokeSessionKey).not.toHaveBeenCalled()
    // Expired: sshd refuses it already.
    expect(await ender({ kept: async () => [['r1', await key('a', NOW)]] }).run()).toEqual([])
  })

  it('dials when the open connection fails, and again when the runner closes the first login', async () => {
    const there = runner('a')
    const { dial } = dialing({ r1: there })
    // As the runner does to a key that went unused too long: it takes the line out and closes.
    dial.mockImplementationOnce(async () => { there.lines.clear(); throw new Error('closed') })
    const live: Revokes = { sessionKeys: async () => { throw new Error('closed') }, revokeSessionKey: async () => {} }
    expect(await ender({ kept: async () => [['r1', await key('a')]], runners: async () => [grant('r1')], live: () => live, dial }).run()).toEqual([])
    expect(dial).toHaveBeenCalledTimes(2)
  })

  it('gives a silent runner a while, then names it', async () => {
    const kept: [string, SessionKey][] = [['r1', await key('a')]]
    vi.useFakeTimers()
    const answer = ender({ kept: async () => kept, runners: async () => [grant('r1', 'studio')], dial: () => new Promise(() => {}) }).run()
    await vi.advanceTimersByTimeAsync(12_000)
    expect(await answer).toEqual(['studio'])
  })

  it('names every runner when this browser’s storage can’t say which have a key', async () => {
    const kept = async () => { throw new Error('storage') }
    expect(await ender({ kept, runners: async () => [grant('r1', 'studio'), { ...grant('r2'), why: 'pending' }] }).run()).toEqual(['studio'])
    expect(await ender({ kept }).run()).toEqual(['another runner'])
  })
})
