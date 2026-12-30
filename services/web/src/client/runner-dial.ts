/// Which of the account's directory runners a granted runner is, to dial it
/// (ov-1536).
///
/// The relay signals by its own ids: a runner's, and this browser's device's.
/// A grant holds neither, only the runner's name, login and pinned host key.
///
/// - **The device** is the one in `directory/me` whose key is this browser's
///   passkey.
/// - **The runner** is one the account has a role on whose grant key is the
///   grant's (ov-1719): `sha256("runner-grant:" + grant id)`, which the relay
///   keeps for each runner from its install id (migration 0041). A runner the
///   relay has no key for yet is found by the grant's name, but only when one
///   runner has that name: two runners can share one, so a shared name picks
///   nothing, and then, as when no runner has the name, every one is asked.
///   The relay refuses all but those this device's key is on.
/// - **SSH says whether that was right.** A runner whose sshd doesn't have the
///   pinned host key is dropped and the next one tried, before any passkey
///   touch. Only the runner that signed in is remembered.

import { isLate, LATE_RETRIES } from './passkey-prompt'
import type { NamedRunner } from './readable-links'
import { ENDED_LIMIT, keyEnded } from './session-key'
import type { RunnerConn, Target } from './tunnel'

interface Row { id: string; name: string; host?: string | null; installId?: string | null; grantKey?: string | null }

export interface Grant {
  id: string
  label: string
}

export interface DialerDeps {
  call(route: string, body: Record<string, unknown>): Promise<{ status: number; body: any }>
  dial(target: Target): Promise<RunnerConn>
  /// A connection on a login this browser already has for `grant` (shared/,
  /// ov-1898), which costs no dial and no touch, or null.
  join?(grant: Grant): Promise<RunnerConn | null>
  /// Whether the runner answers an offer, with nothing opened (tunnel.ts
  /// `reach`): resolves when it does, rejects with the dial's word if not.
  reach(target: Target): Promise<void>
  /// An OpenSSH key line's `SHA256:` fingerprint (crates/web).
  fingerprint(keyLine: string): string
  /// Which runner each grant turned out to be, kept for the next dial. A
  /// browser that keeps nothing only looks again.
  memory: { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }
}

/// Asks the relay's directory.
type Directory = (route: string, body: Record<string, unknown>) => Promise<any>

export class RunnerDialer {
  /// The directory's id for the browser key it was asked about.
  private device: { of: string; id: string } | null = null
  /// By grant: runners whose sshd didn't have the pinned host key.
  private readonly wrong = new Map<string, Set<string>>()
  /// What each connection was dialed as.
  private readonly dialed = new WeakMap<RunnerConn, string>()

  constructor(
    private readonly deps: DialerDeps,
    private readonly account: string,
    private readonly keyLine: () => string,
  ) {}

  private key(grant: Grant): string {
    return `fc-runner:${this.account}:${grant.id}`
  }

  private kept<T>(work: () => T): T | null {
    try {
      return work()
    } catch {
      return null
    }
  }

  private readonly directory: Directory = async (route, body) => {
    const answer = await this.deps.call(route, body).catch(() => null)
    if (answer?.status !== 200) throw new Error(answer?.status === 401 ? 'signed_out' : 'signaling')
    return answer.body
  }

  /// This browser's directory device, asked once it may signal.
  private async myDevice(directory: Directory, me?: any): Promise<string> {
    const of = this.keyLine()
    if (this.device?.of === of) return this.device.id
    me ??= await directory('directory/me', {})
    const mine = this.deps.fingerprint(of)
    // Signing in made it one of the account's devices (ov-1601); the runner
    // decides whether it may connect.
    const usable = (me.devices ?? []).find((d: any) => d.keyAFingerprint === mine && d.state !== 'revoked')
    if (!usable) throw new Error('device_unlisted')
    return (this.device = { of, id: usable.id as string }).id
  }

  /// The runners worth asking for `grant`.
  private async candidates(directory: Directory, grant: Grant, me: any): Promise<string[]> {
    return pick(await this.rows(directory, me), grant, await grantKeyOf(grant.id))
  }

  /// Whether the account still lists `grant`'s runner: by its key, or by its name where the runner has none. A dial
  /// tries the others too (`pick`); this doesn't. Rejects when the directory can't be read.
  async listed(grant: Grant): Promise<boolean> {
    const rows = await this.rows(this.directory, await this.directory('directory/me', {}))
    const key = await grantKeyOf(grant.id)
    const label = grant.label.trim().toLowerCase()
    return rows.some(r => r.grantKey === key || (!r.grantKey && r.name.trim().toLowerCase() === label))
  }

  /// `grants` by the names the account has for them now (ov-1885), for links.
  /// A grant the relay has no runner for keeps only the name it was saved by,
  /// and so do they all when the directory can't be read.
  async names<T extends Grant>(grants: readonly T[]): Promise<(T & NamedRunner)[]> {
    const rows = await this.directory('directory/me', {}).then(me => this.rows(this.directory, me)).catch(() => [])
    return await Promise.all(grants.map(async grant => {
      const key = await grantKeyOf(grant.id)
      const keyed = rows.find(r => r.grantKey === key)
      const [only, another] = rows.filter(r => r.name.trim().toLowerCase() === grant.label.trim().toLowerCase())
      const row = keyed ?? (another || only?.grantKey ? undefined : only)
      return { ...grant, name: row?.name ?? null, host: row?.host ?? null, installId: row?.installId ?? null }
    }))
  }

  /// The account's runners this one may open, by the directory.
  private async rows(directory: Directory, me: any): Promise<Row[]> {
    const rows: Row[] = []
    for (const team of (me.teams ?? []) as { id: string; role: string }[]) {
      if (team.role === 'billing') continue
      const listed = await directory('directory/teams/runners', { team: team.id })
      for (const runner of listed.runners ?? []) {
        if (runner.access?.some((a: { user: string }) => a.user === this.account) && !rows.some(r => r.id === runner.id)) rows.push(runner)
      }
    }
    return rows
  }

  /// A connection on a login this browser already has for `grant`, or null.
  async join(grant: Grant): Promise<RunnerConn | null> {
    return await this.deps.join?.(grant) ?? null
  }

  /// A connection to the runner `grant` names: a shared one when there is.
  async dial(grant: Grant): Promise<RunnerConn> {
    return await this.join(grant) ?? await this.dialNew(grant)
  }

  private dialNew(grant: Grant): Promise<RunnerConn> {
    return this.find(grant, this.directory, async target => {
      const conn = await this.deps.dial(target)
      this.dialed.set(conn, target.runner)
      return conn
    })
  }

  /// One look at which runners answer (ov-1873): a function that resolves
  /// when a grant's runner does, and otherwise rejects with the word its dial
  /// would. It finds the runner as `dial` does, opens nothing and costs no
  /// passkey touch. The directory is read once for the whole look.
  look(): (grant: Grant) => Promise<void> {
    const asked = new Map<string, Promise<any>>()
    const once: Directory = (route, body) => {
      const key = JSON.stringify([route, body])
      const answer = asked.get(key) ?? this.directory(route, body)
      asked.set(key, answer)
      return answer
    }
    return async grant => void (await this.find(grant, once, async target => {
      await this.deps.reach(target)
      return true
    }))
  }

  /// What `reach` makes of the first runner that takes `grant`'s device.
  private async find<T>(grant: Grant, directory: Directory, reach: (target: Target) => Promise<T>): Promise<T> {
    const wrong = this.wrong.get(grant.id)
    let offline = false
    const attempt = async (runner: string, device: string): Promise<T | null> => {
      try {
        return await reach({ runner, device })
      } catch (e) {
        const word = (e as Error).message
        if (word === 'not_enrolled') return null
        if (word !== 'runner_offline') throw e
        offline = true
        return null
      }
    }

    const remembered = this.kept(() => this.deps.memory.get(this.key(grant)))
    if (remembered && !wrong?.has(remembered)) {
      const conn = await attempt(remembered, await this.myDevice(directory))
      if (conn) return conn
      // A refusal means look again. So does offline, once: the runner this
      // grant last reached may be one since installed again under a new row
      // (ov-1719), and the look below says offline if nothing else answers.
      if (!offline) this.kept(() => this.deps.memory.remove(this.key(grant)))
    }

    const me = await directory('directory/me', {})
    const device = await this.myDevice(directory, me)
    for (const runner of await this.candidates(directory, grant, me)) {
      if (runner === remembered || wrong?.has(runner)) continue
      const conn = await attempt(runner, device)
      if (conn) return conn
    }
    throw new Error(offline ? 'runner_offline' : 'not_enrolled')
  }

  /// The runner `conn` reached signed in: it is the grant's.
  connected(grant: Grant, conn: RunnerConn): void {
    const runner = this.dialed.get(conn)
    if (runner) this.kept(() => this.deps.memory.set(this.key(grant), runner))
  }

  /// Dial `grant` and sign in with `use`. A runner with another host key is
  /// passed over; with no other left, that is the answer. One that stopped
  /// waiting for the passkey is dialed again (passkey-prompt.ts `LATE`), with
  /// `again` told first, and so is one that ended a login the session key
  /// signed, for the passkey (session-key.ts `keyEnded`).
  async open<T>(grant: Grant, use: (conn: RunnerConn) => Promise<T>, again: () => void = () => {}): Promise<{ value: T; conn: RunnerConn }> {
    let mismatch: Error | null = null
    // Each round rules a runner out, or is one of a few late or ended ones, so this ends.
    this.wrong.delete(grant.id)
    const shared = await this.join(grant)
    if (shared) {
      try {
        return { value: await use(shared), conn: shared }
      } catch {
        // A login of this tab's own may still work.
        shared.close()
      }
    }
    for (let late = 0, ended = 0; ; ) {
      let conn: RunnerConn
      try {
        conn = await this.dialNew(grant)
      } catch (e) {
        throw mismatch ?? e
      }
      try {
        const value = await use(conn)
        this.connected(grant, conn)
        return { value, conn }
      } catch (e) {
        conn.close()
        if (isLate(e) && late++ < LATE_RETRIES) {
          again()
          continue
        }
        if (keyEnded(e) && ended++ < ENDED_LIMIT) continue
        const runner = this.dialed.get(conn)
        if ((e as Error).message !== 'host_key_changed' || !runner) throw e
        mismatch = e as Error
        const set = this.wrong.get(grant.id) ?? new Set()
        this.wrong.set(grant.id, set.add(runner))
        this.kept(() => this.deps.memory.remove(this.key(grant)))
      }
    }
  }
}

/// `sha256("runner-grant:" + id)`, hex: the relay's `grantKey` for the runner
/// a grant with this id names (services/relay `directory/runners.ts`).
export async function grantKeyOf(id: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`runner-grant:${id}`))
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
}

/// Which of `rows` to ask for `grant`, in order: the one whose grant key is
/// the grant's; otherwise the one runner with the grant's name, of those the
/// relay has no key for; otherwise every runner. Never a runner chosen by a
/// name another runner shares (ov-1719).
export function pick(rows: { id: string; name: string; grantKey?: string | null }[], grant: Grant, key: string): string[] {
  const exact = rows.filter(r => r.grantKey === key)
  if (exact.length) return exact.map(r => r.id)
  const same = (r: { name: string }) => r.name.trim().toLowerCase() === grant.label.trim().toLowerCase()
  const named = rows.filter(same)
  const unkeyed = named.filter(r => !r.grantKey)
  if (named.length === 1 && unkeyed.length === 1) return [unkeyed[0].id]
  return rows.map(r => r.id)
}
