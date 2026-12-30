/// A real runner for the native screens (ov-1964, ov-1945's plan item 4):
/// Glacier's `PushTransport` on the native side, over a `PushLink` whose calls
/// cross the DOM bridge to the hidden component (dom/GlacierCore), where the
/// web client's own link (`runnerLink`, services/web/src/client/glacier-link.ts)
/// runs over fc-web's session. So a topic is read, an event heard and an
/// answer written exactly as Glacier on the web does them; only the reads'
/// and events' JSON crosses into Hermes. The bytes on the wire are wire.ts's.
///
/// The connection dials, connects the transport, and when the runner is lost
/// dials again, a second, then two, then four, up to thirty: the transport resets
/// every open topic on the new link, so each is read again from a snapshot.
/// Coming back to the app, and the network returning, cut that wait short, and
/// nothing is dialed while the app is in the background (ov-2116, `Presence`).
///
/// The Node tests load this file as it is.

import type { Changes, Outcome, Page, Repair, Topic } from '@farcooler/glacier-core/protocol/messages'
import type { PushLink, TopicRead } from '@farcooler/glacier-core/protocol/push'
import type { Limits, Write } from '@farcooler/glacier-core/protocol/transport'
import { readFile, type Coming } from './downloads'
import { sendWithFiles } from './uploads'

/// The bridge's calls the link makes.
export interface LinkCalls {
  call(call: 'linkDial' | 'linkSpaces' | 'linkRead' | 'linkMoves' | 'linkFollow' | 'linkOlder' | 'linkWrite' | 'linkPiece' | 'linkSend' | 'linkFile' | 'linkFilePiece' | 'linkBoxDraft' | 'linkRepairs' | 'linkRepair' | 'linkClose' | 'linkLook' | 'tunnelOpen' | 'tunnelClose' | 'linkLogin' | 'linkEnroll' | 'linkKeep' | 'linkForget' | 'linkDevices' | 'linkRevoke' | 'linkRemove' | 'sessionKeyNames', arg?: string): Promise<string>
}

/// A runner's workspace. `label` is the core's name for it in a list: "Main · farcooler", never a second "Main".
export interface Space { id: string; name?: string; label?: string }
export const labelOf = (space: Space): string => space.label ?? space.name ?? space.id

/// What a dial answers: the session's id in the component, and the runner's workspaces.
export interface Dialed {
  link: number
  workspaces: Space[]
  /// What its runner takes beside a message, which doesn't change while it is connected.
  limits?: Limits | null
}

/// The workspace this device was last on, on this runner.
export interface Remembered {
  get(): string | null
  set(workspace: string): void
}

/// One session's `PushLink`, its calls by the session's id. `hear` is given
/// each event the component heard on this session, and `limits` is its dial's.
export function bridgedLink(core: LinkCalls, link: number, limits: Limits | null = null): PushLink & { hear(json: string): void } {
  let listener: ((json: string) => void) | null = null
  let uploads = 0
  const ask = <T>(call: Parameters<LinkCalls['call']>[0], body: object): Promise<T> =>
    core.call(call, JSON.stringify({ link, ...body })).then(out => JSON.parse(out) as T)
  return {
    subscribe: heard => { listener = heard },
    hear: json => listener?.(json),
    read: topic => ask<TopicRead>('linkRead', { topic }),
    // The component's link reads the engine's steps on the plan's news (ov-2237), and says `engine_steps` when what the
    // Agents list shows of them moved. Only this side knows the list is open, so it asks. A call that fails is a session
    // that is going: the next one reads everything again.
    moves(topic, event) {
      if (topic.kind !== 'agents' || (event.workspace && event.workspace !== topic.workspace)) return false
      if (event.kind === 'plan_changed') void ask<boolean>('linkMoves', { topic, event }).catch(() => {})
      return event.kind === 'engine_steps'
    },
    follow: (topic, after) => ask<{ changes: Changes; after: string } | null>('linkFollow', { topic, after }),
    older: (topic: Topic, before: string) => ask<Page>('linkOlder', { topic, before }),
    async write(action: Write) {
      if (action.action === 'say' && action.files?.length) return sendWithFiles(++uploads, action, piece => ask<null>('linkPiece', piece), send => ask<null>('linkSend', send))
      await ask<null>('linkWrite', { write: action })
    },
    file: (terminal, file) => readFile(terminal, file, wanted => ask<Coming>('linkFile', wanted), take => ask<string>('linkFilePiece', take)),
    limits: () => limits,
    boxDraft: terminal => ask<string>('linkBoxDraft', { terminal }),
    repairs: (at, failed) => ask<Repair[]>('linkRepairs', { at, failed }),
    repair: (at, repair, reason) => ask<Outcome>('linkRepair', { at, repair, reason }),
  }
}

/// How the connection stands, for the screens.
export type Status =
  /// `why` the last try failed, or the runner was lost, when this dial follows by itself; none on the first and on one the person asked for.
  | { state: 'dialing'; tries: number; why?: string }
  | { state: 'live'; workspaces: readonly Space[] }
  | { state: 'lost'; why: string; retryMs: number }
  /// Not tried again until the person asks (`again`).
  | { state: 'stopped'; why: string }
  | { state: 'closed' }

export interface Connection {
  readonly status: Status
  /// The workspace on show, kept while the connection is lost and dialed again; null until the runner has named its own.
  /// It is the one asked for (`show`), else the one remembered, else the runner's first.
  readonly workspace: string | null
  /// Every workspace the runner named when it was last dialed, or asked again (`name`).
  readonly workspaces: readonly Space[]
  /// Show `workspace`, and remember it. While the runner isn't connected, one it hasn't named waits for the next dial:
  /// a tapped notification comes before the connection does. Connected, one it didn't name is gone, or newer than the
  /// dial: the app stays where it is, and `name` says which.
  show(workspace: string): void
  /// Whether the runner has `workspace`. One it hasn't named may be newer than the dial, so a connected runner is asked for
  /// its workspaces again. Rejects while there is no runner to ask, or if it is lost before it answers. `once`: nobody
  /// pressed anything, so one the runner didn't name when asked isn't asked of again on this connection.
  name(workspace: string, once?: boolean): Promise<boolean>
  /// The session in the component, null while there is none.
  readonly link: number | null
  /// Told each time `status` moves.
  onStatus(listener: () => void): () => void
  /// Dial now, unless it is dialing or live already.
  again(): void
  /// Take the session `dial` opens in place of the one there is, which stays until then and if `dial` fails.
  swap(dial: () => Promise<Dialed>): Promise<void>
  dispose(): void
}

/// Whether the app is in front, and what makes a wait to dial again pointless (wiring/presence.ts).
export interface Presence {
  /// In the background: nothing is dialed.
  away(): boolean
  /// `listener` hears the app come back from the background, and the network return. Returns the function that stops it.
  onBack(listener: () => void): () => void
}

export interface ConnectionDeps {
  core: LinkCalls
  /// The transport's `connect`: the first link, and each that replaces a lost one.
  connect(link: PushLink): void
  after(run: () => void, ms: number): () => void
  /// Opens a session: `linkDial`, the local bridge's, when not said (remote.ts has the other).
  dial?(): Promise<Dialed>
  /// Whether a dial that failed with `why` waits for the person instead of being tried again.
  stops?(why: string): boolean
  remembered?: Remembered
  /// The workspaces as the last launch left them (kept/lists.ts), on show until the runner names its own.
  before?: { workspace: string; workspaces: readonly Space[] }
  /// The app's place and the network's return; always in front, and told of neither, when not said.
  presence?: Presence
  /// What happened to the connection, for the local test setup's log.
  log?(what: string, detail: object): void
}

/// How often the app looks at its link while it is in front.
export const LOOK_MS = 1000

/// Look at the link each second while the app is in front, on the app's own clock (ov-2239). The link's quiet rule runs
/// in the hidden component, whose timers may be late: a look makes it give up a dead path on time.
export function lookWhileFront(core: LinkCalls, link: () => number | null, away: () => boolean, every: (run: () => void, ms: number) => () => void): () => void {
  return every(() => {
    const id = link()
    if (id !== null && !away()) void core.call('linkLook', JSON.stringify({ link: id })).catch(() => {})
  }, LOOK_MS)
}

const RETRY_MS = 1000
const RETRY_MAX_MS = 30_000

/// Dial now, and again whenever the runner is lost. `hear` is the component's
/// `event` prop: an event of a session, by its id.
export function connectRunner(deps: ConnectionDeps): Connection & { hear(link: number, json: string): void } {
  let status: Status = { state: 'dialing', tries: 0 }
  const listeners = new Set<() => void>()
  const set = (next: Status): void => {
    status = next
    for (const listener of [...listeners]) listener()
  }
  let current: (PushLink & { hear(json: string): void }) | null = null
  let currentId = -1
  let workspaces: readonly Space[] = deps.before?.workspaces ?? []
  let workspace: string | null = [deps.before && deps.remembered?.get(), deps.before?.workspace].find(id => workspaces.some(each => each.id === id)) ?? null
  let wanted: string | null = null
  let failures = 0
  let cancel: (() => void) | null = null
  let over = false
  /// Counts the dials begun and the sessions swapped in, so a dial that a swap overtook changes nothing.
  let turn = 0
  /// A dial came due in the background, and waits for the app to be back.
  let due = false
  /// The app came back, or the network did, during a dial: if that one fails, the next follows at once.
  let hurry = false
  /// The workspaces being read again, and those that this session's runner was asked of by itself.
  let naming: Promise<void> | null = null
  let asked = new Set<string>()

  const again = (why: string): void => {
    if (over) return
    if (hurry) return void dial(why)
    const retryMs = Math.min(RETRY_MS * 2 ** failures++, RETRY_MAX_MS)
    set({ state: 'lost', why, retryMs })
    cancel = deps.after(() => void dial(why), retryMs)
  }

  const close = (link: number): void => void deps.core.call('linkClose', JSON.stringify({ link })).catch(() => {})
  const take = (dialed: Dialed): void => {
    failures = 0
    due = false
    hurry = false
    currentId = dialed.link
    naming = null
    asked = new Set()
    workspaces = dialed.workspaces
    const named = (id: string | null | undefined): id is string => workspaces.some(each => each.id === id)
    if (named(wanted)) deps.remembered?.set(wanted)
    workspace = [wanted, workspace, deps.remembered?.get()].find(named) ?? workspaces[0]?.id ?? null
    wanted = null
    current = bridgedLink(deps.core, dialed.link, dialed.limits)
    deps.log?.('runner: dial', { ok: true, link: dialed.link, workspaces: dialed.workspaces.length })
    deps.connect(current)
    set({ state: 'live', workspaces: dialed.workspaces })
  }

  /// The workspaces on this session, read again. One of them that is on show and is no longer named is left, as on a dial.
  const nameAgain = async (): Promise<void> => {
    const mine = current, link = currentId
    if (!mine) throw new Error('closed')
    const now = JSON.parse(await deps.core.call('linkSpaces', JSON.stringify({ link }))) as Space[]
    if (over || current !== mine) throw new Error('closed')
    workspaces = now
    if (!now.some(each => each.id === workspace)) workspace = now[0]?.id ?? null
    set({ state: 'live', workspaces })
  }

  const dial = async (why?: string): Promise<void> => {
    cancel = null
    if (over) return
    due = deps.presence?.away() ?? false
    if (due) return
    hurry = false
    const mine = ++turn
    set({ state: 'dialing', tries: failures + 1, ...(why === undefined ? {} : { why }) })
    let dialed: Dialed
    try {
      dialed = await (deps.dial ? deps.dial() : deps.core.call('linkDial', '').then(out => JSON.parse(out) as Dialed))
    } catch (e) {
      const why = String((e as Error).message ?? e)
      deps.log?.('runner: dial', { ok: false, text: why })
      if (mine !== turn) return
      if (over || !deps.stops?.(why)) return again(why)
      failures = 0
      return set({ state: 'stopped', why })
    }
    if (over || mine !== turn) return close(dialed.link)
    take(dialed)
  }

  /// Dial without waiting, and start the delays over. A runner that waits for the person (`stopped`) is left to them.
  const wake = (): void => {
    if (over) return
    // A dial under way isn't overtaken: two logins would contend for the phone's key.
    if (status.state === 'dialing' && !due) {
      failures = 0
      hurry = true
      return
    }
    if (status.state !== 'lost' && !due) return
    failures = 0
    cancel?.()
    void dial(status.state === 'lost' ? status.why : undefined)
  }

  const unheard = deps.presence?.onBack(wake)
  void dial()
  return {
    get status() { return status },
    get workspace() { return workspace },
    get workspaces() { return workspaces },
    show(next) {
      const named = workspaces.some(each => each.id === next)
      wanted = named || status.state === 'live' ? null : next
      if (!named) return
      deps.remembered?.set(next)
      if (next === workspace) return
      workspace = next
      set(status)
    },
    async name(id, once = false) {
      const has = (): boolean => workspaces.some(each => each.id === id)
      if (has() || (once && asked.has(id))) return has()
      const asks = asked
      asks.add(id)
      // A read under way may have begun before there was this one, so another follows it.
      const before = naming
      const read: Promise<void> = (async () => {
        await before?.catch(() => {})
        if (!has()) await nameAgain()
      })()
      naming = read
      try {
        await read
      } catch (e) {
        asks.delete(id)
        throw e
      } finally {
        if (naming === read) naming = null
      }
      return has()
    },
    get link() { return current ? currentId : null },
    onStatus(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    hear(link, json) {
      if (link !== currentId || !current) return
      current.hear(json)
      // The transport has let this link go (push.ts's `lost`): the session is done, and another is dialed.
      if (json.includes('"kind":"lost"')) {
        const gone = currentId
        current = null
        currentId = -1
        close(gone)
        deps.log?.('runner: lost', { link: gone, event: json })
        again('lost')
      }
    },
    again() {
      if (over || status.state === 'dialing' || status.state === 'live') return
      cancel?.()
      void dial()
    },
    async swap(open) {
      const dialed = await open()
      if (over) {
        close(dialed.link)
        throw new Error('closed')
      }
      turn += 1
      cancel?.()
      cancel = null
      const gone = currentId
      take(dialed)
      if (gone >= 0) close(gone)
    },
    dispose() {
      over = true
      unheard?.()
      cancel?.()
      if (currentId >= 0) close(currentId)
      current = null
      set({ state: 'closed' })
    },
  }
}
