/// Which of the account's directory runners a granted runner is, to dial it
/// (ov-1536).
///
/// The relay signals by its own ids: a runner's, and this browser's device's.
/// A grant holds neither, only the runner's name, login and pinned host key.
///
/// - **The device** is the one in `directory/me` whose key is this browser's
///   passkey.
/// - **The runner** is one the account has a role on, with the grant's name
///   (`farcooler join` registers a runner under the name it grants). When no
///   runner has that name, every one is asked: the relay refuses all but those
///   this device's key is on.
/// - **SSH says whether that was right.** A runner whose sshd doesn't have the
///   pinned host key is dropped and the next one tried, before any passkey
///   touch. Only the runner that signed in is remembered.

import type { RunnerConn, Target } from './tunnel'

export interface Grant {
  id: string
  label: string
}

export interface DialerDeps {
  call(route: string, body: Record<string, unknown>): Promise<{ status: number; body: any }>
  dial(target: Target): Promise<RunnerConn>
  /// An OpenSSH key line's `SHA256:` fingerprint (crates/web).
  fingerprint(keyLine: string): string
  /// Which runner each grant turned out to be, kept for the next dial. A
  /// browser that keeps nothing only looks again.
  memory: { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }
}

export class RunnerDialer {
  private device: string | null = null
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

  private async directory(route: string, body: Record<string, unknown>): Promise<any> {
    const answer = await this.deps.call(route, body).catch(() => null)
    if (answer?.status !== 200) throw new Error(answer?.status === 401 ? 'signed_out' : 'signaling')
    return answer.body
  }

  /// This browser's directory device, asked once it may signal.
  private async myDevice(me?: any): Promise<string> {
    if (this.device) return this.device
    me ??= await this.directory('directory/me', {})
    const mine = this.deps.fingerprint(this.keyLine())
    const rows: any[] = (me.devices ?? []).filter((d: any) => d.keyAFingerprint === mine && d.state !== 'revoked')
    const usable = rows.find(d => d.state === 'trusted' || d.state === 'certified')
    if (!usable) throw new Error(rows.some(d => d.state === 'pending') ? 'device_pending' : 'device_unlisted')
    return (this.device = usable.id as string)
  }

  /// The runners worth asking for `grant`.
  private async candidates(grant: Grant, me: any): Promise<string[]> {
    const rows: { id: string; name: string }[] = []
    for (const team of (me.teams ?? []) as { id: string; role: string }[]) {
      if (team.role === 'billing') continue
      const listed = await this.directory('directory/teams/runners', { team: team.id })
      for (const runner of listed.runners ?? []) {
        if (runner.access?.some((a: { user: string }) => a.user === this.account) && !rows.some(r => r.id === runner.id)) rows.push(runner)
      }
    }
    const named = rows.filter(r => r.name.trim() === grant.label.trim())
    return (named.length ? named : rows).map(r => r.id)
  }

  /// A connection to the runner `grant` names.
  async dial(grant: Grant): Promise<RunnerConn> {
    const wrong = this.wrong.get(grant.id)
    let offline = false
    const attempt = async (runner: string, device: string): Promise<RunnerConn | null> => {
      try {
        const conn = await this.deps.dial({ runner, device })
        this.dialed.set(conn, runner)
        return conn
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
      const conn = await attempt(remembered, await this.myDevice())
      if (conn) return conn
      // Offline is still this runner; a refusal means look again.
      if (offline) throw new Error('runner_offline')
      this.kept(() => this.deps.memory.remove(this.key(grant)))
    }

    const me = await this.directory('directory/me', {})
    const device = await this.myDevice(me)
    for (const runner of await this.candidates(grant, me)) {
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
  /// passed over; with no other left, that is the answer.
  async open<T>(grant: Grant, use: (conn: RunnerConn) => Promise<T>): Promise<{ value: T; conn: RunnerConn }> {
    let mismatch: Error | null = null
    // Each round rules a runner out, so this ends.
    this.wrong.delete(grant.id)
    for (;;) {
      let conn: RunnerConn
      try {
        conn = await this.dial(grant)
      } catch (e) {
        throw mismatch ?? e
      }
      try {
        const value = await use(conn)
        this.connected(grant, conn)
        return { value, conn }
      } catch (e) {
        conn.close()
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
