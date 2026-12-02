// Which directory runner a granted runner is (src/client/runner-dial.ts,
// ov-1536). The relay signals by its own ids; a grant holds a name and a host
// key. The name picks who to ask, and SSH's pinned host key says whether that
// was right.

import { describe, expect, it } from 'vitest'

import { RunnerDialer } from '../src/client/runner-dial'
import type { RunnerConn } from '../src/client/tunnel'

const MINE = 'SHA256:mine'
const GRANT = { id: 'grant-1', label: 'studio' }

type Row = { id: string; name: string; users?: string[] }

function world(options: { runners?: Row[]; teams?: { id: string; role: string }[]; device?: { id: string; state: string } | null; dials?: Record<string, string>; memory?: Record<string, string>; meStatus?: number } = {}) {
  const memory = new Map(Object.entries(options.memory ?? {}))
  const dialed: string[] = []
  const calls: string[] = []
  let device = options.device === undefined ? { id: 'device-1', state: 'trusted' } : options.device
  /// By runner id: the word its dial fails with, if it does.
  const dials = options.dials ?? {}
  const dialer = new RunnerDialer(
    {
      call: async route => {
        calls.push(route)
        if (route === 'directory/me') {
          return {
            status: options.meStatus ?? 200,
            body: {
              teams: options.teams ?? [{ id: 't1', role: 'admin' }],
              devices: [
                { id: 'someone-else', keyAFingerprint: 'SHA256:other', state: 'trusted' },
                ...(device ? [{ ...device, keyAFingerprint: MINE }] : []),
              ],
            },
          }
        }
        const rows = options.runners ?? [{ id: 'runner-a', name: 'studio' }]
        return { status: 200, body: { runners: rows.map(r => ({ id: r.id, name: r.name, access: (r.users ?? ['me']).map(user => ({ user })) })) } }
      },
      dial: async target => {
        dialed.push(`${target.runner}/${target.device}`)
        if (dials[target.runner]) throw new Error(dials[target.runner])
        return { runner: target.runner } as unknown as RunnerConn
      },
      fingerprint: () => MINE,
      memory: { get: k => memory.get(k) ?? null, set: (k, v) => void memory.set(k, v), remove: k => void memory.delete(k) },
    },
    'me',
    () => 'sk-ecdsa-sha2-nistp256@openssh.com AAAA',
  )
  const id = (conn: unknown) => (conn as { runner: string }).runner
  return { dialer, dialed, calls, memory, dials, id, setDevice: (d: typeof device) => (device = d) }
}

describe('finding the runner to signal', () => {
  it('asks for the runner with the grant’s name, as this browser’s own directory device', async () => {
    const w = world({ runners: [{ id: 'runner-b', name: 'laptop' }, { id: 'runner-a', name: ' studio ' }] })
    expect(w.id(await w.dialer.dial(GRANT))).toBe('runner-a')
    expect(w.dialed).toEqual(['runner-a/device-1'])
  })

  it('never signals a runner the account has no role on', async () => {
    const w = world({ runners: [{ id: 'theirs', name: 'studio', users: ['someone'] }, { id: 'mine', name: 'studio' }] })
    expect(w.id(await w.dialer.dial(GRANT))).toBe('mine')
    expect(w.dialed).toEqual(['mine/device-1'])
  })

  it('skips a billing team, whose runners it can’t list', async () => {
    const w = world({ teams: [{ id: 'b', role: 'billing' }] })
    await expect(w.dialer.dial(GRANT)).rejects.toThrow('not_enrolled')
    expect(w.calls).toEqual(['directory/me'])
  })

  it('tries the next runner of that name when one refuses this device', async () => {
    const w = world({ runners: [{ id: 'old', name: 'studio' }, { id: 'new', name: 'studio' }], dials: { old: 'not_enrolled' } })
    expect(w.id(await w.dialer.dial(GRANT))).toBe('new')
  })

  it('does not wander to another name while a runner of this one exists', async () => {
    const w = world({ runners: [{ id: 'a', name: 'studio' }, { id: 'b', name: 'laptop' }], dials: { a: 'runner_offline' } })
    await expect(w.dialer.dial(GRANT)).rejects.toThrow('runner_offline')
    expect(w.dialed).toEqual(['a/device-1'])
  })

  it('tries every runner when none has the name, and says offline over not enrolled', async () => {
    const w = world({ runners: [{ id: 'a', name: 'one' }, { id: 'b', name: 'two' }], dials: { a: 'runner_offline', b: 'not_enrolled' } })
    await expect(w.dialer.dial(GRANT)).rejects.toThrow('runner_offline')
    expect(w.dialed).toEqual(['a/device-1', 'b/device-1'])
  })

  it('stops at a failure that isn’t about which runner it is', async () => {
    const w = world({ runners: [{ id: 'a', name: 'studio' }, { id: 'b', name: 'studio' }], dials: { a: 'no_path' } })
    await expect(w.dialer.dial(GRANT)).rejects.toThrow('no_path')
    expect(w.dialed).toEqual(['a/device-1'])
  })

  it.each([
    [null, 'device_unlisted'],
    [{ id: 'd', state: 'revoked' }, 'device_unlisted'],
  ])('says why this browser can’t signal at all: %j', async (device, word) => {
    const w = world({ device })
    await expect(w.dialer.dial(GRANT)).rejects.toThrow(new Error(word))
    expect(w.dialed).toEqual([])
  })

  // ov-1601: signing in is the whole of a device's standing on the account,
  // so a row the relay wrote before then as `pending` or `certified` dials
  // like any other. Whether the runner admits it is the runner's call.
  it.each(['trusted', 'pending', 'certified'])('dials from a device on the account whatever its old state: %s', async state => {
    const w = world({ device: { id: 'device-1', state } })
    expect(w.id(await w.dialer.dial(GRANT))).toBe('runner-a')
  })

  it.each([[401, 'signed_out'], [502, 'signaling']])('a directory that answers %i is %s', async (meStatus, word) => {
    await expect(world({ meStatus }).dialer.dial(GRANT)).rejects.toThrow(new Error(word))
  })
})

describe('remembering and correcting', () => {
  it('remembers the runner that signed in, and goes straight to it', async () => {
    const w = world()
    await w.dialer.open(GRANT, async () => 'session')
    expect([...w.memory.values()]).toEqual(['runner-a'])
    w.calls.length = 0
    await w.dialer.dial(GRANT)
    // The device is known and so is the runner: nothing but the dial.
    expect(w.calls).toEqual([])
  })

  it('looks again when the remembered runner no longer takes this device', async () => {
    const w = world({ memory: { 'fc-runner:me:grant-1': 'gone' }, dials: { gone: 'not_enrolled' } })
    expect(w.id(await w.dialer.dial(GRANT))).toBe('runner-a')
    expect(w.dialed).toEqual(['gone/device-1', 'runner-a/device-1'])
  })

  it('keeps the remembered runner while it is only offline', async () => {
    const w = world({ memory: { 'fc-runner:me:grant-1': 'runner-a' }, dials: { 'runner-a': 'runner_offline' } })
    await expect(w.dialer.dial(GRANT)).rejects.toThrow('runner_offline')
    expect(w.memory.get('fc-runner:me:grant-1')).toBe('runner-a')
  })

  it('moves on from a runner whose host key isn’t the pinned one', async () => {
    const w = world({ runners: [{ id: 'imposter', name: 'studio' }, { id: 'real', name: 'studio' }] })
    const closed: string[] = []
    const got = await w.dialer.open(GRANT, async conn => {
      conn.close = () => void closed.push(w.id(conn))
      if (w.id(conn) === 'imposter') throw new Error('host_key_changed')
      return w.id(conn)
    })
    expect(got.value).toBe('real')
    expect(closed).toEqual(['imposter'])
    expect(w.memory.get('fc-runner:me:grant-1')).toBe('real')
  })

  it('says the host key changed when no runner has the pinned one', async () => {
    const w = world({ runners: [{ id: 'a', name: 'studio' }, { id: 'b', name: 'studio' }] })
    await expect(
      w.dialer.open(GRANT, async conn => {
        conn.close = () => {}
        throw new Error('host_key_changed')
      }),
    ).rejects.toThrow('host_key_changed')
    expect(w.dialed).toEqual(['a/device-1', 'b/device-1'])
    expect(w.memory.size).toBe(0)
  })

  it('closes the connection and keeps the error when signing in fails another way', async () => {
    const w = world()
    let closed = 0
    await expect(
      w.dialer.open(GRANT, async conn => {
        conn.close = () => void closed++
        throw new Error('passkey_declined')
      }),
    ).rejects.toThrow('passkey_declined')
    expect(closed).toBe(1)
    expect(w.dialed).toHaveLength(1)
  })

  it('works when the browser keeps no storage', async () => {
    const w = world()
    const throwing = () => {
      throw new Error('SecurityError')
    }
    ;(w.dialer as any).deps.memory = { get: throwing, set: throwing, remove: throwing }
    expect((await w.dialer.open(GRANT, async () => 1)).value).toBe(1)
  })
})
