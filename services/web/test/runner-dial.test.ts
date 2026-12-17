// Which directory runner a granted runner is (src/client/runner-dial.ts,
// ov-1536). The relay signals by its own ids; a grant holds an id, a name and
// a host key. The grant's key (its id, hashed) picks who to ask, or its name
// when only one runner has it (ov-1719), and SSH's pinned host key says
// whether that was right.

import { describe, expect, it } from 'vitest'

import { LATE, LATE_RETRIES } from '../src/client/passkey-prompt'
import { grantKeyOf, pick, RunnerDialer } from '../src/client/runner-dial'
import type { RunnerConn } from '../src/client/tunnel'

const MINE = 'SHA256:mine'
const GRANT = { id: 'grant-1', label: 'studio' }

type Row = { id: string; name: string; users?: string[]; grantKey?: string | null; host?: string; installId?: string }

function world(options: { runners?: Row[]; teams?: { id: string; role: string }[]; device?: { id: string; state: string } | null; dials?: Record<string, string>; reaches?: Record<string, string>; memory?: Record<string, string>; meStatus?: number } = {}) {
  const memory = new Map(Object.entries(options.memory ?? {}))
  const dialed: string[] = []
  const reached: string[] = []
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
        return { status: 200, body: { runners: rows.map(r => ({ id: r.id, name: r.name, grantKey: r.grantKey ?? null, host: r.host, installId: r.installId, access: (r.users ?? ['me']).map(user => ({ user })) })) } }
      },
      dial: async target => {
        dialed.push(`${target.runner}/${target.device}`)
        if (dials[target.runner]) throw new Error(dials[target.runner])
        return { runner: target.runner } as unknown as RunnerConn
      },
      reach: async target => {
        reached.push(`${target.runner}/${target.device}`)
        if (options.reaches?.[target.runner]) throw new Error(options.reaches[target.runner])
      },
      fingerprint: () => MINE,
      memory: { get: k => memory.get(k) ?? null, set: (k, v) => void memory.set(k, v), remove: k => void memory.delete(k) },
    },
    'me',
    () => 'sk-ecdsa-sha2-nistp256@openssh.com AAAA',
  )
  const id = (conn: unknown) => (conn as { runner: string }).runner
  return { dialer, dialed, reached, calls, memory, dials, id, setDevice: (d: typeof device) => (device = d) }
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

  it('looks past a remembered runner that is offline, for the row it was installed again as (ov-1719)', async () => {
    const key = await grantKeyOf(GRANT.id)
    const w = world({
      runners: [{ id: 'stale', name: 'studio' }, { id: 'again', name: 'studio', grantKey: key }],
      memory: { 'fc-runner:me:grant-1': 'stale' },
      dials: { stale: 'runner_offline' },
    })
    await w.dialer.open(GRANT, async () => 'session')
    expect(w.dialed).toEqual(['stale/device-1', 'again/device-1'])
    expect(w.memory.get('fc-runner:me:grant-1')).toBe('again')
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

  it('dials again when the runner stopped waiting for the passkey, a few times (ov-1900)', async () => {
    const w = world()
    let tries = 0
    let told = 0
    const open = (failing: number) => w.dialer.open(GRANT, async conn => {
      conn.close = () => {}
      if (tries++ < failing) throw new Error(LATE)
      return 'in'
    }, () => void told++)
    expect((await open(1)).value).toBe('in')
    expect([tries, told, w.dialed.length]).toEqual([2, 1, 2])

    tries = told = 0
    await expect(open(Infinity)).rejects.toThrow(LATE)
    expect([tries, told]).toEqual([1 + LATE_RETRIES, LATE_RETRIES])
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

describe('never by a shared name (ov-1719)', () => {
  const row = (id: string, name: string, grantKey: string | null = null) => ({ id, name, grantKey })

  it('takes the runner whose grant key is the grant’s, whatever its name', async () => {
    const key = await grantKeyOf(GRANT.id)
    expect(pick([row('a', 'studio'), row('b', 'renamed', key), row('c', 'studio')], GRANT, key)).toEqual(['b'])
  })

  it('takes the one runner with the grant’s name when the relay has no key for it', async () => {
    expect(pick([row('a', 'Studio'), row('b', 'laptop')], GRANT, 'k')).toEqual(['a'])
  })

  it('picks nothing by a name two runners share: every runner is asked', async () => {
    expect(pick([row('a', 'studio'), row('b', 'laptop'), row('c', 'studio')], GRANT, 'k')).toEqual(['a', 'b', 'c'])
  })

  it('doesn’t take a runner by name when its key says it is another grant’s', async () => {
    expect(pick([row('a', 'studio', 'other'), row('b', 'laptop')], GRANT, 'k')).toEqual(['a', 'b'])
  })

  it('hashes the grant id as the relay does', async () => {
    // sha256("runner-grant:grant-1"), as services/relay `grantKey` makes it.
    expect(await grantKeyOf('grant-1')).toMatch(/^[0-9a-f]{64}$/)
    expect(await grantKeyOf('grant-1')).not.toBe(await grantKeyOf('grant-2'))
  })

  it('dials only the keyed runner when a stale row shares its name', async () => {
    const w = world({ runners: [{ id: 'stale', name: 'studio' }, { id: 'live', name: 'studio', grantKey: await grantKeyOf(GRANT.id) }] })
    expect(w.id(await w.dialer.dial(GRANT))).toBe('live')
    expect(w.dialed).toEqual(['live/device-1'])
  })
})

// ov-1873: the connect screen asks every runner whether it answers.
describe('looking without connecting', () => {
  it('says which runners answer, reads the directory once, and dials nothing', async () => {
    const w = world({ runners: [{ id: 'a', name: 'studio' }, { id: 'b', name: 'laptop' }], reaches: { b: 'no_answer' } })
    const look = w.dialer.look()
    const said = await Promise.all([GRANT, { id: 'grant-2', label: 'laptop' }].map(g => look(g).then(() => 'yes', e => e.message)))
    expect(said).toEqual(['yes', 'no_answer'])
    expect(w.calls).toEqual(['directory/me', 'directory/teams/runners'])
    expect(w.dialed).toEqual([])
    expect(w.reached).toEqual(['a/device-1', 'b/device-1'])
  })

  it('remembers no runner it only looked at', async () => {
    const w = world()
    await w.dialer.look()(GRANT)
    expect(w.memory.size).toBe(0)
  })

  it('reads the directory again for the next look', async () => {
    const w = world()
    await w.dialer.look()(GRANT)
    await w.dialer.look()(GRANT)
    expect(w.calls.filter(c => c === 'directory/teams/runners')).toHaveLength(2)
  })
})

describe('what a granted runner is called now (ov-1885)', () => {
  it('reads each one’s name and host by its grant key, two with one name included', async () => {
    const other = { id: 'grant-2', label: 'laptop' }
    const w = world({ runners: [
      { id: 'a', name: 'studio', grantKey: await grantKeyOf('grant-2'), host: 'mini.lan', installId: '77aa00bb' },
      { id: 'b', name: 'studio', grantKey: await grantKeyOf('grant-1'), host: 'tower.lan', installId: '3f9a21c0' },
    ] })
    expect(await w.dialer.names([GRANT, other])).toEqual([
      { ...GRANT, name: 'studio', host: 'tower.lan', installId: '3f9a21c0' },
      { ...other, name: 'studio', host: 'mini.lan', installId: '77aa00bb' },
    ])
  })

  it('never takes a name from a runner that is another grant’s', async () => {
    const w = world({ runners: [{ id: 'a', name: 'studio', grantKey: 'someone-else' }] })
    expect((await w.dialer.names([GRANT]))[0].name).toBeNull()
  })

  it('keeps the saved names when the directory can’t be read', async () => {
    const w = world({ meStatus: 500 })
    expect(await w.dialer.names([GRANT])).toEqual([{ ...GRANT, name: null, host: null, installId: null }])
  })
})
