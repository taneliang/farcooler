/// A tab's half of a shared connection (ov-1898); hub.ts says how it works.
///
/// `Sharing` shares nothing in a browser whose SharedWorker ends with
/// its last page (Safari, Firefox): a reload there would lose the connection
/// anyway, so those go on signing in from the tab, as before.

import { connect, connectLocal, type WebRunner } from 'fc-web'

import type { Signed } from '../device'
import { afterMicrotasks } from '../page-leave'
import { endWord } from '../passkey-errors'
import { unlessLate } from '../passkey-prompt'
import type { Grant } from '../runner-dial'
import type { SessionSigner } from '../session-key'
import { NO_SCRIPT, scriptUrl } from '../script-url'
import type { Path, RunnerConn, Target, TunnelConn } from '../tunnel'
import type { LinkKey } from './hub'
import { NEW_STREAM, TAKE_UP_STREAM } from './keep-stream'
import { Calls, carryOver, Handing, portConn, type Port } from './ports'

/// A grant with what SSH needs.
export interface SignInAs extends Grant {
  host_key: string
  user: string
}

export interface SignIn {
  assert: (challenge: Uint8Array) => Promise<Signed>
  /// This browser's session key for the runner, tried before `assert`.
  sessionKey?: SessionSigner
  /// The line of the session key `assert`'s signature will enroll, which the login names (ov-2148).
  enrolls?: string
  onLost: (cause: string, idleMs: number) => void
  writerKey?: string
  /// No click is behind it.
  automatic: boolean
}

export interface TabDeps {
  port: Port
  /// Dial the runner, with the data channel's `protocol`.
  dial(target: Target, protocol: string): Promise<RunnerConn>
  wasm(): Promise<ArrayBuffer>
}

/// How long the worker has to say which login to share, which may take moving
/// its tunnel. A worker that says nothing in this time is one to do without.
const JOIN_WAIT_MS = 60_000
const HELLO_WAIT_MS = 5_000
const OFFER_WAIT_MS = 5_000
/// Longer than the worker's own wait for the runner, so its word is heard.
const CHANNEL_WAIT_MS = 12_000

export class SharedTab {
  private readonly calls: Calls
  private readonly conns = new Map<string, Set<SharedConn>>()
  /// The tunnels this tab carries, by the id the worker knows each by.
  private readonly tunnels = new Map<string, RunnerConn>()
  over = false
  /// The worker let this tab go, and the page is still here.
  dropped = false

  constructor(private readonly deps: TabDeps) {
    const each = (f: (conn: SharedConn) => void) => ({ link }: { link: string }) => {
      for (const conn of this.conns.get(link) ?? []) f(conn)
    }
    this.calls = new Calls(deps.port, {
      sign: async ({ link, challenge }) => {
        const assert = [...(this.conns.get(link) ?? [])].find(conn => conn.assert)?.assert
        if (!assert) throw new Error('closed')
        // The PRF output stays in this tab.
        const { authenticatorData, clientDataJSON, signature } = await assert(challenge)
        return { authenticatorData, clientDataJSON, signature }
      },
      signSession: async ({ link, data }) => {
        const key = [...(this.conns.get(link) ?? [])].find(conn => conn.sessionKey)?.sessionKey
        if (!key) throw new Error('closed')
        return await key.sign(data)
      },
      wasm: () => deps.wasm(),
      carry: async ({ id, link, target }) => {
        const conn = await deps.dial(target, TAKE_UP_STREAM)
        const { port1, port2 } = new MessageChannel()
        this.carry(conn, id, link, port1)
        return new Handing(null, [port2])
      },
      restart: id => this.held(id).restart(),
      path: id => this.held(id).path(),
      up: id => this.held(id).connected(),
      trouble: each(conn => conn.lostPath()),
      // The worker let this tab go: nothing more is coming from it.
      gone: () => {
        this.over = this.dropped = true
        this.calls.close()
      },
    })
  }

  /// Whether the worker answers. `lock` is one this tab holds while it lives.
  async hello(lock: string, within: number): Promise<boolean> {
    return await this.calls.call<boolean>('hello', lock, [], within).catch(() => false)
  }

  visible(on: boolean): void {
    this.calls.tell('visible', on)
  }

  /// The page is going away.
  bye(): void {
    if (this.over) return
    this.over = true
    this.calls.tell('bye')
    this.calls.close()
  }

  async signOut(account: string): Promise<void> {
    await this.calls.call('signOut', account)
  }

  /// A connection on a login some tab made, or null. Rejects with `no_path`
  /// when there is one and nothing reaches its runner from here.
  async join(key: LinkKey): Promise<SharedConn | null> {
    const link = await this.calls.call<string | null>('join', key, [], JOIN_WAIT_MS).catch(e => {
      if ((e as Error).message === 'no_path') throw e
      return null
    })
    return link && !this.over ? new SharedConn(this, this.calls, link) : null
  }

  /// Hand `conn` to the worker, to sign in over.
  async offer(conn: RunnerConn, target: Target): Promise<SharedConn> {
    const id = crypto.randomUUID()
    const { port1, port2 } = new MessageChannel()
    const link = await this.calls.call<string>('offer', { target, id }, [port2], OFFER_WAIT_MS)
    this.carry(conn, id, link, port1)
    return new SharedConn(this, this.calls, link)
  }

  attach(link: string, conn: SharedConn): void {
    const on = this.conns.get(link) ?? new Set()
    this.conns.set(link, on.add(conn))
  }

  /// `conn` lets `link` go. Others here may still be on it.
  detach(link: string, conn: SharedConn): void {
    const on = this.conns.get(link)
    if (!on?.delete(conn) || on.size) return
    this.conns.delete(link)
    this.calls.tell('leave', { link })
  }

  private carry(conn: RunnerConn, id: string, link: string, port: MessagePort): void {
    this.tunnels.set(id, conn)
    conn.watch(() => this.calls.tell('trouble', { link }))
    void carryOver(conn, port).finally(() => this.tunnels.delete(id))
  }

  private held(id: string): RunnerConn {
    const conn = this.tunnels.get(id)
    if (!conn) throw new Error('closed')
    return conn
  }
}

/// `conn`, the channel a tab's session is on, with `ended` told when the runner
/// ends it. It does that to a removed device, so what comes next must be a new
/// login that sshd checks, as when each tab had its own, and never another
/// channel on this one.
function endedBy(conn: TunnelConn, ended: () => void): TunnelConn {
  const { read, close } = conn
  let mine = false
  conn.read = async () => {
    const bytes = await read()
    if (!bytes && !mine) ended()
    return bytes
  }
  conn.close = () => {
    mine = true
    close()
  }
  return conn
}

/// This tab's place on a shared login, as the reconnector holds a connection.
/// Its bytes are its channels', so SSH never reads the connection itself.
export class SharedConn implements RunnerConn {
  /// Asks the passkey, while this is signing in.
  assert: SignIn['assert'] | null = null
  /// Signs with this browser's session key, for as long.
  sessionKey: SignIn['sessionKey'] | null = null
  private over = false
  private whole = true
  private heardAt = Date.now()
  private trouble: (state: string) => void = () => {}
  private readonly channels = new Set<TunnelConn>()

  constructor(private readonly tab: SharedTab, private readonly calls: Calls, private link: string) {
    tab.attach(link, this)
  }

  /// Sign in, unless a tab has already, then run this tab's own session on
  /// the login.
  async signIn(key: LinkKey, { assert, sessionKey, enrolls, onLost, writerKey, automatic }: SignIn): Promise<WebRunner> {
    this.assert = assert
    this.sessionKey = sessionKey
    try {
      const link = await this.calls.call<string>('login', { link: this.link, key, automatic, sessionLine: sessionKey?.line, enrolls })
      if (link !== this.link) {
        const mine = this.link
        this.link = link
        this.tab.attach(link, this)
        this.tab.detach(mine, this)
      }
    } finally {
      this.assert = this.sessionKey = null
    }
    if (this.over) throw new Error('closed')
    const doubt = (e: unknown) => {
      // The login is there and doesn't answer: the next try makes another.
      if ((e as Error).message === 'no_answer') this.calls.tell('doubt', { link: this.link })
      throw e
    }
    const first = endedBy(await this.channel().catch(doubt), () => this.calls.tell('doubt', { link: this.link }))
    return await connectLocal(first, () => this.channel(), onLost, writerKey).catch(doubt)
  }

  private async channel(): Promise<TunnelConn> {
    const port = await this.calls.callForPort('channel', { link: this.link }, CHANNEL_WAIT_MS)
    const conn = portConn(port, () => (this.heardAt = Date.now()))
    const { read, close } = conn
    const done = () => void this.channels.delete(conn)
    conn.read = async () => {
      const bytes = await read()
      if (!bytes) done()
      return bytes
    }
    conn.close = () => {
      done()
      close()
    }
    this.channels.add(conn)
    this.heardAt = Date.now()
    if (this.over) conn.close()
    return conn
  }

  lostPath(): void {
    this.whole = false
    this.trouble('disconnected')
  }

  read(): Promise<null> {
    return Promise.resolve(null)
  }

  write(): void {}

  close(): void {
    if (this.over) return
    this.over = true
    for (const channel of [...this.channels]) channel.close()
    this.tab.detach(this.link, this)
  }

  async restart(): Promise<void> {
    await this.calls.call('move', { link: this.link })
    this.whole = true
  }

  connected(): boolean {
    return !this.over && this.whole
  }

  watch(listener: (state: string) => void): void {
    this.trouble = listener
    if (!this.whole) listener('disconnected')
  }

  quietMs(): number {
    return Date.now() - this.heardAt
  }

  async path(): Promise<Path | null> {
    return await this.calls.call<Path | null>('path', { link: this.link }, [], 3_000).catch(() => null)
  }
}

export interface SharingDeps {
  account: string
  keyLine(): string
  dial(target: Target, protocol?: string): Promise<RunnerConn>
  /// Calls `listener` when the page goes away (page-leave.ts's `tunnels`).
  leaving(listener: () => void): void
}

/// Whether this browser keeps a SharedWorker past its last page, which is what
/// a reload needs: whether it reads the option that asks for it.
function keepsWorkers(): boolean {
  if (typeof SharedWorker === 'undefined' || !navigator.locks) return false
  let kept = false
  try {
    new SharedWorker(scriptUrl(NO_SCRIPT), { get extendedLifetime() { return (kept = true) } } as WorkerOptions)
  } catch {
    // Always: there is no such URL.
  }
  return kept
}

/// What a page shares, for `account`.
export class Sharing {
  /// Null once this browser, or its worker, turned out not to share.
  private tab: Promise<SharedTab | null> | null = null
  private off = false

  constructor(private readonly deps: SharingDeps) {
    deps.leaving(() => {
      const tab = this.tab
      this.tab = null
      // After the links' last words and their own closing.
      void tab?.then(t => t && afterMicrotasks(() => t.bye()))
    })
    document.addEventListener('visibilitychange', () => void this.tab?.then(t => t?.visible(document.visibilityState === 'visible')))
  }

  key(grant: Grant): LinkKey {
    const { host_key, user } = grant as SignInAs
    return { account: this.deps.account, keyLine: this.deps.keyLine(), grant: grant.id, hostKey: host_key, user }
  }

  async join(grant: Grant): Promise<RunnerConn | null> {
    return await (await this.start())?.join(this.key(grant)) ?? null
  }

  async dial(target: Target): Promise<RunnerConn> {
    const tab = await this.start()
    if (!tab) return await this.deps.dial(target)
    const conn = await this.deps.dial(target, NEW_STREAM)
    try {
      return await tab.offer(conn, target)
    } catch {
      // The worker stopped answering: go on without it.
      conn.close()
      if (tab.over && !tab.dropped) throw new Error('closed')
      this.off = true
      return await this.deps.dial(target)
    }
  }

  /// End every login the account's tabs share; resolves once it is done. The
  /// worker takes no login of this page's after that, so one more try at a
  /// runner (end-keys.ts) is dialed from here.
  async signOut(): Promise<void> {
    this.off = true
    await (await this.tab)?.signOut(this.deps.account)
  }

  private start(): Promise<SharedTab | null> {
    if (this.off) return Promise.resolve(null)
    return (this.tab ??= this.make().catch(() => null).then(tab => {
      if (!tab) this.off = true
      return tab
    }))
  }

  private async make(): Promise<SharedTab | null> {
    if (!keepsWorkers()) return null
    const worker = new SharedWorker(scriptUrl(__SHARED_WORKER__), { name: 'fc-shared', type: 'module', extendedLifetime: true } as WorkerOptions)
    const lock = `fc-tab-${crypto.randomUUID()}`
    await new Promise<void>(held => void navigator.locks.request(lock, () => {
      held()
      // Held until the page goes, which is how the worker hears of a crash.
      return new Promise<void>(release => this.deps.leaving(() => afterMicrotasks(release)))
    }))
    const tab = new SharedTab({
      port: worker.port,
      dial: this.deps.dial,
      wasm: async () => await (await fetch(__WASM__.web)).arrayBuffer(),
    })
    if (!await tab.hello(lock, HELLO_WAIT_MS)) return null
    tab.visible(document.visibilityState === 'visible')
    return tab
  }
}

/// Sign in to a runner over `conn`, whichever kind it is.
export async function signInOver(conn: RunnerConn, key: LinkKey, on: SignIn): Promise<WebRunner> {
  if (conn instanceof SharedConn) return await conn.signIn(key, on)
  const { sessionKey, enrolls, onLost, writerKey } = on
  // Why a prompt failed, for the runner's log when this connection closes.
  const asking = async (challenge: Uint8Array) => {
    try {
      const signed = await on.assert(challenge)
      conn.blame?.(undefined)
      return signed
    } catch (e) {
      conn.blame?.(endWord())
      throw e
    }
  }
  return await unlessLate(asking, () => conn.connected(), assert => connect(conn, key.hostKey, key.user, key.keyLine, assert, onLost, writerKey, sessionKey?.line, sessionKey?.sign, enrolls))
}

/// How long looking for a shared login may take before the page says so.
const SAY_AFTER_MS = 300

/// `joining`, with `say` called if it takes a while: a tunnel may have to be
/// made for the login to go on.
export async function joinShown(joining: Promise<RunnerConn | null>, say: () => void): Promise<RunnerConn | null> {
  const timer = setTimeout(say, SAY_AFTER_MS)
  return await joining.catch(() => null).finally(() => clearTimeout(timer))
}
