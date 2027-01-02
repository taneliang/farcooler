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
/// Coming back is the usual way in, and no fault (ov-2365). The session from before is asked for first (`linkBack`,
/// back.ts), since the runner holds it for 15 minutes; one that can't be had back is dialed anew at once. A new one is
/// dialed beside it only when the runner hasn't said in `MOVE_MS` that it has the session, or the path isn't back
/// `HELD_WAIT_MS` after it did: a whole login is no quicker than the rest of a move (ov-2382). Until a try made since has failed, the status says when the app came back
/// (`since`) and gives no reason, and a loss that iOS made in the background is never one.
///
/// A path that goes while the app is in front (`path`, from the component) is moved the same way: silence ends a session
/// only when it can't be (ov-2382).
///
/// The Node tests load this file as it is.

import type { Changes, Outcome, Page, Repair, Topic } from '@farcooler/glacier-core/protocol/messages'
import type { PushLink, TopicRead } from '@farcooler/glacier-core/protocol/push'
import type { Limits, Write } from '@farcooler/glacier-core/protocol/transport'
import { readFile, type Coming } from './downloads'
import { sendWithFiles } from './uploads'

/// The bridge's calls the link makes.
export interface LinkCalls {
  call(call: 'linkDial' | 'linkSpaces' | 'linkRead' | 'linkMoves' | 'linkFollow' | 'linkOlder' | 'linkWrite' | 'linkPiece' | 'linkSend' | 'linkFile' | 'linkFilePiece' | 'linkBoxDraft' | 'linkRepairs' | 'linkRepair' | 'linkClose' | 'linkLook' | 'linkBack' | 'linkAway' | 'tunnelOpen' | 'tunnelClose' | 'linkLogin' | 'linkEnroll' | 'linkKeep' | 'linkForget' | 'linkDevices' | 'linkRevoke' | 'linkRemove' | 'sessionKeyNames', arg?: string): Promise<string>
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
  /// `since`: the app came to the front then (ms), and no try has failed since; null while it is still in the background.
  | { state: 'dialing'; tries: number; why?: string; since?: number | null }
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
  /// `listener` hears the app come back from the background, after `away` ms there, and the network return, which has
  /// none. Returns the function that stops it.
  onBack(listener: (away?: number) => void): () => void
  /// `listener` hears the app go to the background.
  onAway?(listener: () => void): () => void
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
  /// Whether the dial under way waits for the person (the passkey's sheet), so that coming back doesn't begin another.
  asking?(): boolean
  now?(): number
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
/// Away for this long, what the app shows is read again before it is vouched for: the runner's end was most likely gone
/// (back.ts's `ASLEEP_MS`). Away for less, the session is asked with nothing said, unless it doesn't answer.
const ASLEEP_MS = 20_000
/// Away for this long, iOS has frozen a dial under way, and whatever it was waiting for has gone by.
const FROZEN_MS = 5000
/// How long the runner may take to say that it has the session from before, until a new one is dialed beside it. Whichever
/// is first is used. Two calls to the relay and the way back, which took 3 to 4 s at 850 ms there and back.
export const MOVE_MS = 6000
/// How long the path may take once it has said so.
export const HELD_WAIT_MS = 12_000
/// A dial that ends with one of these never had a connection to lose.
const UNANSWERED = new Set(['lost', 'closed'])

/// Dial now, and again whenever the runner is lost. `hear` is the component's
/// `event` prop: an event of a session, by its id.
export function connectRunner(deps: ConnectionDeps): Connection & { hear(link: number, json: string): void } {
  const now = deps.now ?? Date.now
  /// When the app came to the front (ms), until a try made since has failed or the runner is connected; null while it is
  /// in the background. Opening the app is coming to the front too.
  let front: number | null | undefined = deps.presence?.away() ? null : now()
  const since = (): { since?: number | null } => front === undefined ? {} : { since: front }
  let status: Status = { state: 'dialing', tries: 0, ...since() }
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
  let hurry: 'back' | 'network' | null = null
  /// The app is in the background, as its own listener says: on the way back it is still so until it is active.
  let left = false
  /// The session from before is being asked for: stops the wait that dials one beside it.
  /// `beside` is that one: not dialed yet, on its way, or the word it failed with.
  let moving: { stop(): void; held(): void; why?: string; beside: 'not yet' | 'dialing' | { failed: string } } | null = null
  /// The workspaces being read again, and those that this session's runner was asked of by itself.
  let naming: Promise<void> | null = null
  let asked = new Set<string>()

  const again = (why: string): void => {
    if (over) return
    // What the background did to a connection is no news: the app dials once it is back.
    if (left) return rest()
    // A dial begun before the app was back isn't a try made since.
    if (hurry === 'back') return void dial()
    front = undefined
    if (hurry) return void dial(why)
    const retryMs = Math.min(RETRY_MS * 2 ** failures++, RETRY_MAX_MS)
    set({ state: 'lost', why, retryMs })
    cancel = deps.after(() => void dial(why), retryMs)
  }

  /// Nothing is under way, and nothing is waited for, until the app is back.
  const rest = (): void => {
    cancel?.()
    cancel = null
    due = true
    front = null
    set({ state: 'dialing', tries: 0, since: null })
  }

  /// `why`, a word for the runner's log (crates/rtc's `reason::from_peer`).
  const close = (link: number, why?: string): void => void deps.core.call('linkClose', JSON.stringify({ link, why })).catch(() => {})
  const take = (dialed: Dialed): void => {
    failures = 0
    due = false
    hurry = null
    front = undefined
    moving?.stop()
    moving = null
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

  const dial = async (why?: string, beside = false): Promise<void> => {
    cancel = null
    if (over) return
    due = left || (deps.presence?.away() ?? false)
    if (due) return
    hurry = null
    const mine = ++turn
    if (!beside) set({ state: 'dialing', tries: failures + 1, ...(why === undefined ? {} : { why }), ...since() })
    let dialed: Dialed
    try {
      dialed = await (deps.dial ? deps.dial() : deps.core.call('linkDial', '').then(out => JSON.parse(out) as Dialed))
    } catch (e) {
      const word = String((e as Error).message ?? e)
      deps.log?.('runner: dial', { ok: false, text: word })
      if (mine !== turn) return
      // The session from before may still answer, and decides once it has.
      if (moving) return void (moving.beside = { failed: word })
      return failed(word)
    }
    if (over || mine !== turn) return close(dialed.link, 'not-needed')
    const gone = currentId
    take(dialed)
    // One from before, which this was dialed beside.
    if (gone >= 0) close(gone, 'replaced')
  }

  const failed = (word: string): void => {
    const why = UNANSWERED.has(word) ? 'no_answer' : word
    if (over || !deps.stops?.(word)) return again(why)
    failures = 0
    front = undefined
    set({ state: 'stopped', why })
  }

  /// Let the session there is go, without its having said that it is lost. The transport is told so, as by the session
  /// itself: what is sent from now on waits for the next, and isn't given to one that is closed.
  const drop = (): void => {
    moving?.stop()
    moving = null
    const gone = currentId, was = current
    current = null
    currentId = -1
    was?.hear('{"kind":"lost"}')
    if (gone >= 0) close(gone, 'not-moved')
  }

  /// Have the session from before answer again after `away` ms, or a new one in its place. `why`: its path went with the
  /// app in front, which is a loss like any other until it is back.
  const move = (away: number, why?: string): void => {
    const mine = current, link = currentId, from = now()
    moving?.stop()
    // One dialed beside it the last time the app was here goes on, and is still taken if it is first.
    const beside = moving?.beside === 'dialing' && away < FROZEN_MS ? 'dialing' : 'not yet'
    if (beside === 'not yet') turn += 1
    const me: NonNullable<typeof moving> = moving = { stop: () => {}, held: () => {}, why, beside }
    const back = (): void => set({ state: 'dialing', tries: 1, ...(why === undefined ? {} : { why }), ...since() })
    const wait = (ms: number): void => void (me.stop = deps.after(() => {
      // Gone again: the next return asks anew.
      if (moving !== me || left) return
      // Away for a moment, it was thought to be there still.
      if (status.state === 'live') back()
      if (me.beside !== 'not yet') return
      me.beside = 'dialing'
      void dial(undefined, true)
    }, ms))
    wait(MOVE_MS)
    me.held = () => {
      me.stop()
      wait(HELD_WAIT_MS)
    }
    if (away >= ASLEEP_MS || why !== undefined || status.state !== 'live') back()
    const mineStill = (): boolean => !over && moving === me && current === mine
    deps.core.call('linkBack', JSON.stringify(why === undefined ? { link } : { link, lost: true })).then(() => {
      if (!mineStill()) return
      deps.log?.('runner: back', { ok: true, away, why, ms: now() - from })
      me.stop()
      moving = null
      front = undefined
      // One dialed beside it closes itself once it is there.
      turn += 1
      if (status.state !== 'live') set({ state: 'live', workspaces })
    }, e => {
      if (!mineStill()) return
      deps.log?.('runner: back', { ok: false, away, why, ms: now() - from, text: String((e as Error).message ?? e) })
      unheld()
    })
  }
  /// The session from before is gone. A new one is dialed now, if it isn't already.
  const unheld = (): void => {
    const beside = moving?.beside, why = moving?.why
    drop()
    if (left) return rest()
    if (typeof beside === 'object') return failed(beside.failed)
    if (beside !== 'dialing') return void dial(why)
    set({ state: 'dialing', tries: 1, ...(why === undefined ? {} : { why }), ...since() })
  }

  /// The network is back. Dial without waiting, and start the delays over. A runner that waits for the person (`stopped`)
  /// is left to them.
  const wake = (): void => {
    if (over || moving) return
    // A dial under way isn't overtaken: two logins would contend for the phone's key.
    if (status.state === 'dialing' && !due) {
      failures = 0
      hurry ??= 'network'
      return
    }
    if (status.state !== 'lost' && !due) return
    failures = 0
    cancel?.()
    void dial(status.state === 'lost' ? status.why : undefined)
  }
  /// The app is back after `away` ms: the session from before, or a new one at once.
  const back = (away: number): void => {
    left = false
    if (over || status.state === 'stopped') return
    front = now()
    if (current) return move(away)
    failures = 0
    if (status.state === 'dialing' && !due) {
      if (away < FROZEN_MS || deps.asking?.()) {
        hurry = 'back'
        return set({ state: 'dialing', tries: 1, since: front })
      }
      // Frozen on its way: it is let go, and closes itself if it still gets there.
      turn += 1
    }
    cancel?.()
    void dial()
  }
  /// The app is going: nothing it is waiting for is said, nor a reason, until it is back.
  const away = (): void => {
    left = true
    if (currentId >= 0) void deps.core.call('linkAway', JSON.stringify({ link: currentId })).catch(() => {})
    if (over || status.state === 'live' || status.state === 'stopped') return
    if (status.state === 'lost') return rest()
    front = null
    set({ state: 'dialing', tries: 1, since: null })
  }

  const unheard = [deps.presence?.onBack(gone => gone === undefined ? wake() : back(gone)), deps.presence?.onAway?.(away)]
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
      // The component's own word about the path, and not the runner's news.
      if (json === '{"kind":"held"}') return moving?.held()
      if (json.startsWith('{"kind":"path"')) {
        // In the background it waits for the return, which asks anyway.
        if (moving || left || deps.presence?.away()) return
        deps.log?.('runner: path', { link, event: json })
        return move(0, 'lost')
      }
      current.hear(json)
      // The transport has let this link go (push.ts's `lost`): the session is done, and another is dialed.
      if (json.includes('"kind":"lost"')) {
        const gone = currentId
        current = null
        currentId = -1
        close(gone, (JSON.parse(json) as { cause?: string }).cause)
        deps.log?.('runner: lost', { link: gone, event: json })
        // While it is being asked for, that is its answer.
        if (moving) unheld()
        else again('lost')
      }
    },
    again() {
      if (over || status.state === 'dialing' || status.state === 'live') return
      cancel?.()
      front = undefined
      void dial()
    },
    async swap(open) {
      const dialed = await open()
      if (over) {
        close(dialed.link, 'not-needed')
        throw new Error('closed')
      }
      turn += 1
      cancel?.()
      cancel = null
      const gone = currentId
      take(dialed)
      if (gone >= 0) close(gone, 'replaced')
    },
    dispose() {
      over = true
      for (const stop of unheard) stop?.()
      cancel?.()
      moving?.stop()
      if (currentId >= 0) close(currentId)
      current = null
      set({ state: 'closed' })
    },
  }
}
