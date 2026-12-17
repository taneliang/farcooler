/// The SharedWorker's half of a shared connection (ov-1898): one SSH login for
/// each runner, held for every tab and kept across a reload.
///
/// - **The worker holds the SSH session, a tab carries it.** No browser has
///   WebRTC in a worker, so one tab's data channel carries the bytes
///   (keep-stream.ts). When that tab goes, another that is open, or the next
///   to load, dials the runner and takes the stream up.
/// - **Each tab runs its own session** on channels this opens, as ssh's
///   ControlMaster does, so a tab's panes, draft and liveness are its own.
/// - **No new power.** The passkey still signs every SSH login, asked for in
///   the tab that wants it. What is shared is one login's connection, only
///   with tabs of this origin signed in to the same account with the same key
///   and the same grant, and Sign Out closes it.
///
/// Everything the browser gives is handed in (`HubDeps`), so a test runs this
/// without a worker.

import type { Signed } from '../device'
import type { Target, TunnelConn } from '../tunnel'
import { BYE_MS, type Carrier, KeptStream } from './keep-stream'
import { Calls, Handing, portCarrier, portConn, type Port } from './ports'

/// Which login a tab may share: all of it must match.
export interface LinkKey {
  account: string
  keyLine: string
  grant: string
  hostKey: string
  user: string
}

/// An SSH login, as crates/web's `WebLink` is.
export interface Login {
  channel(conn: TunnelConn): Promise<unknown>
  free(): void
}

export interface HubDeps {
  /// SSH in over `conn`, signing with `sign` (one touch). `wasm` fetches the
  /// module the first time.
  openLink(conn: TunnelConn, key: LinkKey, sign: (challenge: Uint8Array) => Promise<Signed>, wasm: () => Promise<ArrayBuffer>): Promise<Login>
  /// Resolves once the tab holding the lock `name` is gone.
  gone(name: string): Promise<void>
}

/// The most tabs on one login. sshd allows 10 channels on a connection by
/// default (`MaxSessions`), and each tab takes one and one a pane.
export const MAX_TABS = 5
/// How long a login nobody uses is held, for a page that is reloading.
export const LINGER_MS = 60_000
/// How long the last word a page wrote may take to reach the runner.
const GOODBYE_MS = 250
/// How long a hidden tab lets one in view sign in first.
const HIDDEN_WAIT_MS = 1_000
/// How long a stream may be silent before joining it moves it first. Tabs
/// using one hear from the runner every 3 s (`Liveness::TUNNEL`).
const QUIET_MS = 6_000
/// How long a tab has to move its tunnel, and to dial another: tunnel.ts's own
/// limits, and a little.
const MOVE_WAIT_MS = 18_000
const DIAL_WAIT_MS = 35_000
/// How long a lost tunnel may take to replace before the tabs are told.
const TELL_AFTER_MS = 2_000
const CHANNEL_WAIT_MS = 10_000

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const wordOf = (e: unknown) => (e as Error).message

interface Tunnel {
  tab: Tab
  id: string
  carrier: Carrier
  /// Resolves once it closed.
  closed: Promise<void>
}

class Link {
  readonly id = crypto.randomUUID()
  key: LinkKey | null = null
  login: Login | null = null
  readonly tabs = new Set<Tab>()
  tunnel: Tunnel | null = null
  /// A tab found it doesn't answer: nobody new joins.
  doubted = false
  /// It had gone silent when its last tab let go.
  leftSilent = false
  moving: Promise<void> | null = null
  linger: ReturnType<typeof setTimeout> | undefined
  readonly stream: KeptStream

  constructor(readonly target: Target, lost: (link: Link) => void, ended: (link: Link) => void) {
    this.stream = new KeptStream(() => lost(this), () => ended(this))
  }
}

interface Tab {
  calls: Calls
  visible: boolean
  gone: boolean
  /// Accounts signed out while this tab was open: it can't join one again.
  signedOut: Set<string>
  /// This tab's channels, by link.
  channels: Map<Link, Set<{ finish(): void }>>
}

const sameKey = (a: LinkKey, b: LinkKey) => JSON.stringify(a) === JSON.stringify(b)

export class Hub {
  private readonly links = new Map<string, Link>()
  private readonly tabs = new Set<Tab>()
  /// Logins under way, by key.
  private readonly logins = new Map<string, Promise<unknown>>()

  constructor(private readonly deps: HubDeps) {}

  /// A tab connected. `port` is its own.
  add(port: Port): void {
    const tab: Tab = { calls: null!, visible: true, gone: false, signedOut: new Set(), channels: new Map() }
    const on = (f: (link: Link, arg: any) => unknown) => (arg: any) => {
      const link = this.links.get(arg.link)
      if (!link) throw new Error('closed')
      return f(link, arg)
    }
    tab.calls = new Calls(port, {
      hello: lock => {
        void this.deps.gone(lock).then(() => this.left(tab))
        return true
      },
      visible: visible => void (tab.visible = visible),
      join: key => this.join(tab, key),
      offer: ({ target, id }, ports) => this.offer(tab, target, id, ports[0]!),
      login: on((link, arg) => this.login(tab, link, arg)),
      channel: on(link => this.channel(tab, link)),
      move: on(link => this.move(link, tab)),
      path: on(link => link.tunnel?.tab.calls.call('path', link.tunnel.id, [], 2_000).catch(() => null) ?? null),
      trouble: on(link => link.tunnel?.tab === tab && this.tell(link, 'trouble')),
      doubt: on(link => void (link.doubted = true)),
      leave: ({ link }) => {
        const found = this.links.get(link)
        if (found) this.drop(tab, found)
      },
      bye: () => this.left(tab),
      signOut: account => this.signOut(account),
    })
    this.tabs.add(tab)
  }

  /// A login this tab may share, carried, or null when it needs its own.
  /// `no_path` when the login is there and this network has no way to its
  /// runner: a new one would find none either, after as long again.
  private async join(tab: Tab, key: LinkKey): Promise<string | null> {
    if (tab.signedOut.has(key.account)) return null
    const link = [...this.links.values()].reverse().find(l =>
      // Never one an older runner won't keep: the tab that carries it would
      // take it from the others as it closed.
      l.login && l.key && sameKey(l.key, key) && l.stream.keeps && !l.doubted && !l.stream.over && (l.tabs.has(tab) || l.tabs.size < MAX_TABS))
    if (!link) return null
    const silent = link.stream.quietMs() > QUIET_MS && (link.tabs.size > 0 || link.leftSilent)
    // Held from here, so it doesn't end while its tunnel is made.
    this.admit(tab, link)
    try {
      // Silent while in use, over a tunnel that has a path: the far end is
      // gone, and no tunnel brings it back.
      if (silent && link.tunnel && await link.tunnel.tab.calls.call('up', link.tunnel.id, [], 2_000).catch(() => false)) {
        link.doubted = true
        throw new Error('silence')
      }
      if (!link.stream.carried || link.stream.quietMs() > QUIET_MS) await this.move(link, tab)
    } catch (e) {
      const unreached = !link.stream.carried && wordOf(e) === 'no_path'
      this.drop(tab, link)
      if (unreached) throw new Error('no_path')
      return null
    }
    return link.id
  }

  /// A tunnel a tab dialed for a login of its own.
  private offer(tab: Tab, target: Target, id: string, port: MessagePort): string {
    const link = new Link(target, l => void this.lost(l), l => this.ended(l))
    this.links.set(link.id, link)
    this.admit(tab, link)
    link.tunnel = this.tunnel(tab, link, id, port)
    link.stream.start(link.tunnel.carrier)
    return link.id
  }

  private tunnel(tab: Tab, link: Link, id: string, port: MessagePort): Tunnel {
    let close!: () => void
    const closed = new Promise<void>(done => (close = done))
    const carrier = portCarrier(port, (c, m) => link.stream.heard(c, m), c => {
      close()
      if (link.tunnel?.carrier === c) link.tunnel = null
      link.stream.dropped(c)
    })
    return { tab, id, carrier, closed }
  }

  /// Sign in over `link`, or join a login another tab made meanwhile. Answers
  /// the link this tab is on.
  private async login(tab: Tab, link: Link, { key, automatic }: { key: LinkKey; automatic: boolean }): Promise<string> {
    const name = JSON.stringify(key)
    // Every tab loses a dropped connection at once. One signs in, the one in
    // view first; the others wait and share it. A click never waits: the
    // prompt it would wait for may be in a tab nobody sees.
    if (automatic) {
      if (!tab.visible) await wait(HIDDEN_WAIT_MS)
      while (this.logins.has(name)) await this.logins.get(name)!.catch(() => {})
    }
    // This tab has a tunnel of its own here, whatever became of the other's.
    const shared = await this.join(tab, key).catch(() => null)
    if (shared) {
      if (shared !== link.id) this.drop(tab, link)
      return shared
    }
    if (tab.signedOut.has(key.account)) throw new Error('signed_out')
    if (link.stream.over || tab.gone) throw new Error('closed')
    const opening = this.deps.openLink(
      link.stream,
      key,
      challenge => tab.calls.call<Signed>('sign', { link: link.id, challenge: challenge.slice() }),
      () => tab.calls.call<ArrayBuffer>('wasm', null),
    )
    this.logins.set(name, opening)
    try {
      const login = await opening
      if (link.stream.over) throw new Error('closed')
      link.key = key
      link.login = login
      return link.id
    } finally {
      if (this.logins.get(name) === opening) this.logins.delete(name)
    }
  }

  /// A channel to the runner's daemon, as a port of bytes.
  private async channel(tab: Tab, link: Link): Promise<Handing> {
    if (!link.login || !link.tabs.has(tab)) throw new Error('closed')
    const { port1, port2 } = new MessageChannel()
    const conn = portConn(port1)
    const mine = tab.channels.get(link)
    const held = { finish: () => conn.close() }
    mine?.add(held)
    const shut = conn.close
    conn.close = () => {
      mine?.delete(held)
      shut()
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('no_answer')), CHANNEL_WAIT_MS)))
      await Promise.race([link.login.channel(conn), late])
    } catch (e) {
      conn.close()
      throw e
    } finally {
      clearTimeout(timer)
    }
    return new Handing(null, [port2])
  }

  /// Put a working tunnel under `link`: the one it has, moved to the network
  /// the device is on now, or a new one. One at a time.
  private move(link: Link, asker?: Tab): Promise<void> {
    return (link.moving ??= this.moveNow(link, asker).finally(() => (link.moving = null)))
  }

  private async moveNow(link: Link, asker?: Tab): Promise<void> {
    if (link.stream.over) throw new Error('closed')
    const tunnel = link.tunnel
    if (tunnel && link.stream.carried) {
      try {
        return await tunnel.tab.calls.call('restart', tunnel.id, [], MOVE_WAIT_MS)
      } catch (e) {
        // The runner still holds that connection: no path to it for now.
        if (!['no_session', 'closed', 'no_answer'].includes(wordOf(e)) || !link.login) throw e
      }
    }
    if (!link.stream.keeps) throw new Error('no_session')
    let word = 'no_session'
    const tabs = [...link.tabs].sort((a, b) => Number(b === asker) - Number(a === asker) || Number(b.visible) - Number(a.visible))
    for (const tab of tabs) {
      if (tab.gone) continue
      const id = crypto.randomUUID()
      try {
        const port = await tab.calls.callForPort('carry', { id, link: link.id, target: link.target }, DIAL_WAIT_MS)
        const next = this.tunnel(tab, link, id, port)
        await link.stream.takeUp(next.carrier)
        link.tunnel = next
        return
      } catch (e) {
        word = wordOf(e)
        // The runner let it go: no tunnel can take it up.
        if (link.stream.over) throw new Error('no_session')
      }
    }
    throw new Error(word)
  }

  /// The tunnel under `link` went. Another tab makes one; the tabs hear of it
  /// only when that takes a while, and then ask too.
  private async lost(link: Link): Promise<void> {
    if (!link.login) return link.stream.close()
    if (!link.tabs.size) return
    const timer = setTimeout(() => this.tell(link, 'trouble'), TELL_AFTER_MS)
    try {
      await this.move(link)
    } catch {
      this.tell(link, 'trouble')
    } finally {
      clearTimeout(timer)
    }
  }

  private admit(tab: Tab, link: Link): void {
    clearTimeout(link.linger)
    link.tabs.add(tab)
    if (!tab.channels.has(link)) tab.channels.set(link, new Set())
    this.tell(link, 'tabs', link.tabs.size)
  }

  /// `tab` lets `link` go.
  private drop(tab: Tab, link: Link): void {
    if (!link.tabs.delete(tab)) return
    const channels = tab.channels.get(link) ?? []
    tab.channels.delete(link)
    // The page ends each itself, after its last word; this is for one that
    // couldn't.
    setTimeout(() => { for (const channel of [...channels]) channel.finish() }, GOODBYE_MS)
    if (link.tabs.size) return this.tell(link, 'tabs', link.tabs.size)
    // Nobody may join a doubted one, so nothing waits for anybody.
    if (!link.login || link.doubted) return link.stream.close()
    link.leftSilent = link.stream.quietMs() > QUIET_MS
    link.linger = setTimeout(() => this.close(link), LINGER_MS)
  }

  /// `tab` closed, reloaded or crashed.
  private left(tab: Tab): void {
    if (tab.gone) return
    tab.gone = true
    this.tabs.delete(tab)
    for (const link of [...tab.channels.keys()]) this.drop(tab, link)
    for (const link of [...this.links.values()]) {
      const tunnel = link.tunnel
      if (tunnel?.tab !== tab) continue
      link.tunnel = null
      link.stream.dropped(tunnel.carrier)
    }
    tab.calls.close()
  }

  /// End every login of `account`. Answers once each runner has heard, which
  /// it says by closing the tunnel, or had the time to: the page signing out
  /// waits for this, since the tunnels may be its own.
  private async signOut(account: string): Promise<void> {
    for (const tab of this.tabs) tab.signedOut.add(account)
    const links = [...this.links.values()].filter(link => link.key?.account === account)
    for (const link of links) link.doubted = true
    if (!links.length) return
    // The tabs' own word for the runner goes out first.
    await wait(GOODBYE_MS)
    const heard = links.map(link => link.tunnel?.closed)
    for (const link of links) this.close(link)
    await Promise.race([Promise.all(heard), wait(BYE_MS)])
  }

  private close(link: Link): void {
    clearTimeout(link.linger)
    link.stream.close()
  }

  /// `link`'s stream is over.
  private ended(link: Link): void {
    if (!this.links.delete(link.id)) return
    clearTimeout(link.linger)
    for (const tab of link.tabs) {
      const channels = tab.channels.get(link) ?? []
      tab.channels.delete(link)
      for (const channel of [...channels]) channel.finish()
    }
    const login = link.login
    link.login = null
    link.tunnel = null
    login?.free()
  }

  private tell(link: Link, what: string, arg?: unknown): void {
    for (const tab of link.tabs) tab.calls.tell(what, { link: link.id, arg })
  }
}
