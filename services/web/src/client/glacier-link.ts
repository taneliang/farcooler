/// A `PushLink` over the browser's `WebRunner` (ov-1762, ov-1742): what the
/// frame's two topics read from the real runner.
///
/// - `agents:<workspace>` is `terminal.list` and Needs You, projected by the
///   core (`glacierAgents`): the Agents list. It is read when the topic opens
///   and again only when a terminal, fleet or task event says it moved
///   (`touches` in glacier-core protocol/push.ts), so a runner where nothing
///   happens is sent nothing, and only the rows whose `v` changed reach the
///   store. `ticketAgents:<id>` is the same read, projected to the agents on
///   an open ticket in any workspace (ov-2114).
/// - `needs` is each runner's `needs_you.list` (`glacierNeeds`), read again
///   on `needs_you_changed`: only what is open, and the push transport hands
///   the store only the rows that changed. The Engine's drafts waiting for
///   approval are among its decisions, so nothing else is read (ov-1755).
/// - An answer, on Needs you or on the pane's question card, is written to
///   the runner the item came from: an agent's ask (`answer`) or a ticket's
///   question (`answerDecision`, a draft's Approve and a reply among them).
///
/// - `board:<workspace>` and its tabs are glacier-board-link.ts's (ov-1756):
///   read once, then only what changed since the board's revision.
/// - `search:<workspace>` is every ticket of the board, for the palette
///   (ov-1897): read when the palette opens, then only what changed.
/// - `thread:<terminal>` is the orchestrator's rows (ov-1743): the newest
///   page of `agent.rows` when it opens, then `agent.rows_follow`, which the
///   runner holds open while nothing changes; older pages of 200 as the pane
///   scrolls up. The core projects them (`glacierRows`). Nothing re-reads the
///   transcript: a page is read only when the runner can't say what changed.
/// - The pane's writes: a message as typed (`compose`, with what was pasted,
///   ov-1739; `composeImages` when files go with it, ov-1895) and Stop
///   (`interrupt`). The files a thread draws are read by their row and place
///   (`agentFile`, `agentImage`).
///
/// - `ticket:<id>` is an open ticket (ov-1757): its page and newest notes,
///   read when it opens and when a `task_changed` names it, older notes a
///   page at a time; on a runner behind the one in front too. `changed:…` is
///   how many files it changes, read apart because git can be slow.
///
/// - `landings:<workspace>` is glacier-landings-link.ts's (ov-1759): one page
///   of `landing.list` (ov-1765), then each change as its event carries it.
/// - `plan:<workspace>` is glacier-plan-link.ts's (ov-1758): the Plan's four
///   sections (`plan.sections`), and after that only the ones that moved. Its
///   writes are a ruling's Keep, Keep all and an initiative's Next line.
///
/// - `chats` is Workspaces (ov-2246): `workspace.chats` whole, then followed as
///   a thread is, each answer only the rows that differ from those held.
///
/// Nothing here polls.

import type { LandingAt, Limits, Outcome, PushLink, Repair, Topic, TopicRead, Write, WriterState } from './glacier/app'
import { eventFeed, writerFeed, type WriterSource } from './runner-events'
import { BoardLink, type BoardCore, type BoardRunner } from './glacier-board-link'
import { LandingsLink, type LandingsRunner } from './glacier-landings-link'
import { PlanLink } from './glacier-plan-link'
import { withdrawHandled } from './notice-withdraw'

/// The parts of a `WebRunner` the link uses. The thread's and the writes'
/// are absent from a runner that only lists (the tests of the frame).
export interface LinkedRunner extends BoardRunner, LandingsRunner {
  subscribe(listener: ((json: string) => void) | undefined): void
  terminals(): Promise<string>
  needsYou(): Promise<string>
  agentRows?(terminal: string, before: number | undefined, limit: number): Promise<string>
  agentRowsFollow?(terminal: string, epoch: number, afterRev: number, waitMs: number): Promise<string>
  /// An open ticket (ov-1757): its page with the newest notes, the notes before one, and how many files it changes.
  glacierTicket?(task: string, front: boolean): Promise<string>
  glacierNotes?(task: string, before: string): Promise<string>
  /// The workspaces as chats (ov-2246), and how far one was read.
  glacierChats?(after: string, waitMs: number): Promise<string>
  chatRead?(workspace: string, atMs: number): Promise<void>
  glacierChanged?(task: string, worktree: string): Promise<string>
  addNote?(task: string, body: string): Promise<void>
  board_intent?(workspace: string, intent: string): Promise<void>
  /// `pasted` is what of `text` the person pasted; a runner before ov-1739 takes the two arguments.
  compose?(terminal: string, text: string, pasted: string[], key?: string): Promise<boolean>
  /// `compose` with images and files beside the words, and what it takes of them (ov-1895).
  composeImages?(terminal: string, text: string, images: { mime: string; data: Uint8Array }[], pasted: string[], files?: { name: string; data: Uint8Array }[], key?: string): Promise<boolean>
  composeLimits?(): string
  /// `composeImages` in place of the draft in the agent's box, and that draft (ov-2235).
  composeOver?(terminal: string, text: string, images: { mime: string; data: Uint8Array }[], pasted: string[], files: { name: string; data: Uint8Array }[], expected?: string, key?: string): Promise<boolean>
  boxDraft?(terminal: string): Promise<string>
  /// The bytes of a file the agent sent, and of an image on a message, by their row and place.
  agentFile?(terminal: string, row: string, index: number): Promise<Uint8Array>
  agentImage?(terminal: string, row: string, index: number): Promise<Uint8Array>
  interrupt?(terminal: string): Promise<void>
  answer?(terminal: string, ask: string, option: string): Promise<void>
  answerDecision?(task: string, body: string): Promise<void>
  keepRuling?(ruling: string): Promise<void>
  reorderTask?(task: string, anchor: string, after: boolean): Promise<void>
  keepAllRulings?(workspace: string): Promise<number>
  setThemeNext?(theme: string, next: string): Promise<void>
  /// Whether this browser may restart and start (ov-1896), and the call that does it (work_view's `Intent`).
  may_operate?(): boolean
  work_intent?(intent: string): Promise<string | undefined>
  /// A terminal's input lease (`terminal-writer.ts` draws the same): read, watch or take it, and
  /// hear when it moves.
  terminal_writer?(terminal: string, action: 'status' | 'watch' | 'take-over'): Promise<string>
  on_terminal_writer_change?(listener?: (terminal: string | null) => void): void
}

/// A runner connected behind the one in front, by the id its items carry;
/// `name` is what Needs you calls it (an item with no ticket or terminal,
/// such as a Claude sign-in, is shown by its runner's name).
export interface Beside {
  id: string
  name: string
  runner: LinkedRunner
}

/// The core's projections (`fc-web`'s `glacierAgents`, `glacierNeeds`,
/// `glacierRows` and `glacierRowsFollow`, and the
/// Board's `glacierBoard` and `glacierBoardReads`).
export interface Projections extends BoardCore {
  agents(request: string): string
  needs(list: string): string
  rows?(page: string, thread: string): string
  rowsFollow?(answer: string, thread: string, epoch: number): string
  landings?(request: string): string
  plan?(request: string): string
  /// The Agents list has the engine's steps too (ov-2237): the app's Home lists who is at work, and an engine step is in
  /// no list of terminals. The web's own list opens a terminal from each row, so it takes none.
  engineSteps?: boolean
  /// A refused restart or start, as a sentence (`workFailure`).
  failure?(word: string, code: string, what: string): string
  /// A ticket the runner won't show, as a sentence (`boardFailure`).
  ticketFailure?(word: string, code: string, what: string): string
}

/// The newest rows a thread opens with, and the older pages after (ARCHITECTURE.md, data plan).
export const NEWEST_ROWS = 100
export const OLDER_ROWS = 200
/// How long the runner holds a follow while nothing changes (ms).
export const FOLLOW_WAIT_MS = 20_000

/// A terminal's input lease as `terminal_writer` answers it: `claim` says nobody holds it.
type Lease = WriterState & { why?: string; action?: { intent: 'take-over' | 'claim' } | null }
/// Said of a terminal no other device is known to have taken from this one.
const UNTAKEN: WriterState = Object.freeze({ writable: true, label: '', reason: '' })
/// How soon a failed read of a lease is tried again, doubling up to the ceiling, as `terminal-writer.ts` does.
const LEASE_RETRY_MS = 2_000
const LEASE_RETRY_CEILING_MS = 30_000

/// `beside` are the runners connected behind the one in front, for their
/// Needs you alone: the `needs`
/// topic is the union of their lists, read again on any of their
/// `needs_you_changed`, and nothing else of theirs reaches the frame. A
/// runner that can't be reached right now adds nothing. `name` is the runner
/// in front's, for Needs you as `Beside.name` is, and `id` its id, by which
/// a read of the list takes handled notifications down (notice-withdraw.ts).
///
/// `writtenTo` is the terminals the pane has written to, so watches (`runnerLinks`).
export function runnerLink(runner: LinkedRunner, project: Projections, beside: readonly Beside[] = [], name = '', id = '', writtenTo = new Set<string>()): PushLink & { reread(): void } {
  const nothing = (): TopicRead => ({ changes: {}, more: null })
  /// The runner an item or a ticket names: "" is the one in front.
  const at = (id: string): LinkedRunner | undefined => (id === '' ? runner : beside.find(other => other.id === id)?.runner)
  const stops: (() => void)[] = []
  let heard: ((json: string) => void) | undefined
  /// Each write the pane and Needs you make, by its action (the Write's own names, not the runner's words). Each resolves true
  /// once sent, or undefined when this runner can't make it.
  /// A restart or a start, refused in the core's words. Its terminal's event reads the list again; asking for that
  /// too covers a runner that sends none.
  const launch = async (intent: object): Promise<true | undefined> => {
    if (!runner.work_intent) return undefined
    try {
      await runner.work_intent(JSON.stringify(intent))
    } catch (error) {
      const { message, code, what } = error as Error & { code?: string; what?: string }
      throw new Error(project.failure?.(message, code ?? '', what ?? '') ?? message)
    }
    heard?.(JSON.stringify({ kind: 'fleet_changed' }))
    return true
  }
  // The input lease (ov-2034). A pane that has written to a terminal watches its lease, so the runner tells it when
  // another device takes the terminal; one that never has says nothing of it, since its Send takes it anyway.
  // A write taken, or a lease taken over. The runner tells everyone of the move but the device that made it, so
  // whatever here shows the terminal reads its hold again (a viewer that sent is the writer now).
  const writing = (terminal: string): void => {
    writtenTo.add(terminal)
    if (runner.on_terminal_writer_change) writerFeed(runner as WriterSource).moved(terminal)
  }
  // The terminals a message went to on this connection. One gone past another's lease leaves this page no viewer: its
  // next goes the same way (ov-2235). One whose lease was taken from it since still says so.
  const wentTo = new Set<string>()
  const lease = async (terminal: string, action: 'status' | 'watch' | 'take-over'): Promise<Lease | null> => {
    if (!runner.terminal_writer) return null
    return JSON.parse(await runner.terminal_writer(terminal, action)) as Lease | null
  }
  const writes: { [A in Write['action']]?: (write: Extract<Write, { action: A }>) => Promise<true | undefined> } = {
    restart: write => launch({ action: 'restart', terminal: write.terminal }),
    rename: write => launch({ action: 'rename', terminal: write.terminal, name: write.name }),
    close: write => launch({ action: 'close', terminal: write.terminal }),
    note: async write => {
      const target = at(write.runner)
      if (!target?.addNote) return undefined
      await target.addNote(write.ticket, write.text)
      return true
    },
    seen: async write => {
      if (!runner.board_intent) return undefined
      await runner.board_intent(write.workspace, JSON.stringify({ action: 'mark', task: write.ticket, through: write.through }))
      return true
    },
    chatRead: async write => {
      if (!runner.chatRead) return undefined
      await runner.chatRead(write.workspace, write.at)
      return true
    },
    keep: async write => {
      if (!runner.keepRuling) return undefined
      await runner.keepRuling(write.ruling)
      return true
    },
    keepAll: async write => {
      if (!runner.keepAllRulings) return undefined
      await runner.keepAllRulings(write.workspace)
      return true
    },
    next: async write => {
      if (!runner.setThemeNext) return undefined
      await runner.setThemeNext(write.initiative, write.text)
      return true
    },
    moveTicket: async write => {
      if (!runner.reorderTask) return undefined
      await runner.reorderTask(write.ticket, write.anchor, write.after)
      return true
    },
    moveTheme: async write => {
      if (!runner.workflow_call) return undefined
      await runner.workflow_call('plan.theme_move', JSON.stringify({ theme: write.initiative, to: write.to }))
      return true
    },
    startAgent: write => launch({ action: 'start_on_ticket', ticket: write.ticket, preset: write.agent }),
    start: write => launch({ action: 'start_orchestrator', workspace: write.workspace, harness: write.agent }),
    say: async write => {
      const { files = [], over } = write
      if (over ? !runner.composeOver : files.length ? !runner.composeImages : !runner.compose) return undefined
      try {
        const images = files.filter(file => file.image).map(({ mime, data }) => ({ mime, data }))
        const others = files.filter(file => !file.image).map(({ name: called, data }) => ({ name: called, data }))
        if (over) await runner.composeOver!(write.terminal, write.text, images, [...write.pasted], others, over.expected ?? undefined, write.key)
        else if (files.length) {
          await runner.composeImages!(write.terminal, write.text, images, [...write.pasted], others, write.key)
        } else await runner.compose!(write.terminal, write.text, [...write.pasted], write.key)
      } catch (error) {
        // The runner grants the lease before the agent's own checks: a message it refused for the agent's sake
        // (not running, a dialog) still made this device the writer.
        const { what } = error as { what?: string }
        if (what && what !== 'writer_busy' && what !== 'writer_taken_over') writing(write.terminal)
        throw error
      }
      wentTo.add(write.terminal)
      writing(write.terminal)
      return true
    },
    stop: async write => {
      if (!runner.interrupt) return undefined
      await runner.interrupt(write.terminal)
      return true
    },
    // To the runner the item came from: an agent's ask, or a ticket's question as a note (a decision, a
    // draft's Approve, a reply). The item itself carries which.
    answer: async write => {
      const target = at(write.runner)
      if (!target) throw new Error('closed')
      const { press } = write
      if ('ask' in press && target.answer) await target.answer(press.terminal, press.ask, press.option)
      else if ('task' in press && target.answerDecision) await target.answerDecision(press.task, press.body)
      else return undefined
      return true
    },
  }
  const rows = async (terminal: string, before: number | undefined, limit: number): Promise<TopicRead> => {
    if (!runner.agentRows || !project.rows) return nothing()
    return JSON.parse(project.rows(await runner.agentRows(terminal, before, limit), terminal)) as TopicRead
  }
  /// An open ticket's page and newest notes. A runner that refuses it has answered: the page says why, and its next
  /// change asks again. Any other failure is the transport's, which tries again itself.
  const ticket = async ({ id, runner: on }: Extract<Topic, { kind: 'ticket' }>): Promise<TopicRead> => {
    const target = at(on ?? '')
    if (!target?.glacierTicket) throw new Error('closed')
    try {
      const page = await target.glacierTicket(id, !on)
      return { ...(JSON.parse(page) as TopicRead), newest: 'note' }
    } catch (error) {
      const { message, code, what } = error as Error & { code?: string; what?: string }
      if (message !== 'refused' && message !== 'runner_too_old' && message !== 'not-found') throw error
      const missing = project.ticketFailure?.(message, code ?? '', what ?? '') ?? message
      return { changes: { page: { put: [{ id, v: 0, key: '', title: '', glyph: 'todo', state: '', tabs: [], brief: [], missing }] } }, more: null }
    }
  }
  /// Every workspace as a chat (ov-2246): the rows, then only those that changed, which the runner answers as they do. A
  /// runner from before them has none and nothing to follow, and the app lists its workspaces by name.
  const chats = async (): Promise<TopicRead> => {
    if (!runner.glacierChats) return nothing()
    try {
      return JSON.parse(await runner.glacierChats('', 0)) as TopicRead
    } catch (error) {
      if ((error as Error).message === 'runner_too_old') return nothing()
      throw error
    }
  }
  /// What the agents are read from. An event moves both the Agents list and an open ticket's agents, so reads begun
  /// together share one; a later read asks again, since this one may not have seen what it is for.
  let begun: Promise<[string, string]> | null = null
  const fleet = (): Promise<[string, string]> => {
    if (!begun) {
      begun = Promise.all([runner.terminals(), runner.needsYou()])
      queueMicrotask(() => { begun = null })
    }
    return begun
  }
  /// Each workspace's engine steps (`plan.agents`), read apart from the Agents list, which never waits for them:
  /// `agents` is what was last read, `stale` that the Plan has news since, `failed` that the last read didn't answer.
  /// `followed` is that an open list heard news during the read in flight, so another follows it. `gap` is that news
  /// went unread while no list followed it (it was closed, or events were missed), until a read begun since answers:
  /// until then, none held is not none at work.
  interface Steps { agents?: unknown[]; digest?: string; gap?: object; followed: boolean; stale: boolean; failed: boolean; reading: boolean }
  const engine = new Map<string, Steps>()
  /// Read them if they may have moved, one read at a time, and say so when what the list shows of them did.
  const readSteps = (workspace: string): Steps => {
    let steps = engine.get(workspace)
    if (!steps) engine.set(workspace, (steps = { followed: false, stale: true, failed: false, reading: false }))
    const held = steps
    if (!held.stale || held.reading || !runner.workflow_call) return held
    held.stale = false
    held.followed = false
    held.reading = true
    const gap = held.gap
    const moved = () => heard?.(JSON.stringify({ kind: 'engine_steps', workspace }))
    void runner.workflow_call('plan.agents', JSON.stringify({ workspace, held: held.digest })).then(reply => {
      const { digest, agents } = JSON.parse(reply) as { digest?: string; agents?: unknown[] }
      held.reading = false
      const failed = held.failed
      const filled = !!gap && held.gap === gap
      if (filled) held.gap = undefined
      held.failed = false
      held.digest = digest
      if (agents) held.agents = agents
      // An unchanged answer is news too where the list was partial for want of it.
      const news = !!agents || failed || (filled && !held.agents?.length)
      // News that came during this read, which may not have seen it, for a list still following.
      if (held.followed || held.gap) readSteps(workspace)
      if (news) moved()
    }, () => {
      held.reading = false
      held.stale = true
      // Said once: the transport then reads the topic again, a little later each time, which reads these.
      const news = !held.failed
      held.failed = true
      if (news) moved()
    })
    return held
  }
  const board = new BoardLink(runner, project)
  const landings = new LandingsLink(runner, project.landings)
  const plan = new PlanLink(runner, project.plan)
  /// The page's `landing.*` calls (crates/client session/landings.rs).
  const landingCall = async <T>(method: string, { workspace, landing }: LandingAt, args: object): Promise<T> => {
    if (!runner.workflow_call) throw new Error('unsupported')
    return JSON.parse(await runner.workflow_call(method, JSON.stringify({ workspace, landing, ...args }))) as T
  }
  return {
    // Through each runner's one event feed (runner-events.ts): `WebRunner.subscribe` holds a single listener, so
    // calling it here would be replaced by the next caller's, and the Agents list would stop hearing terminals come and
    // go (ov-1778).
    subscribe: listener => {
      stops.splice(0).forEach(stop => stop())
      heard = listener
      if (!listener) return
      // The landings' link takes a landing from its event before the topic is told to read what it holds.
      stops.push(eventFeed(runner).listen(json => {
        landings.hear(json)
        if (json.includes('"events_missed"')) landings.forget()
        if (project.engineSteps && (json.includes('"plan_changed"') || json.includes('"events_missed"'))) {
          const { workspace } = JSON.parse(json) as { workspace?: string }
          const missed = json.includes('"events_missed"')
          for (const [id, steps] of engine) {
            if (workspace && workspace !== id) continue
            steps.stale = true
            if (missed) steps.gap = {}
          }
        }
        listener(json)
      }))
      // Of the runners behind it, what their asks and an open ticket of theirs hear.
      for (const { id, runner: other } of beside) {
        stops.push(eventFeed(other).listen(json => {
          const event = JSON.parse(json) as { kind?: string }
          if (event.kind === 'needs_you_changed' || event.kind === 'task_changed') listener(JSON.stringify({ ...event, runner: id }))
        }))
      }
    },
    // A step that starts, ends or pauses is told as the plan's news, which no terminal event is. So is much else, so
    // that news reads the steps alone, and the list again only once they are seen to have moved.
    moves: (topic, event) => {
      if (!project.engineSteps || topic.kind !== 'agents') return false
      if (event.workspace && event.workspace !== topic.workspace) return false
      if ((event.kind as string) === 'plan_changed') {
        const held = engine.get(topic.workspace)
        if (held?.reading) held.followed = true
        else readSteps(topic.workspace)
      }
      return (event.kind as string) === 'engine_steps'
    },
    async read(topic: Topic): Promise<TopicRead> {
      if (topic.kind === 'needs') {
        const lists = await Promise.all([runner.needsYou(), ...beside.map(({ runner: other }) => other.needsYou().catch(() => null))])
        const who = [{ id: '', name }, ...beside.map(other => ({ id: other.id, name: other.name }))]
        const runners = lists.flatMap((list, i) => list ? [{ ...who[i], items: (JSON.parse(list) as { items?: unknown[] }).items ?? [] }] : [])
        const ids = (items: unknown[]) => items.flatMap(item => typeof (item as { id?: unknown })?.id === 'string' ? [(item as { id: string }).id] : [])
        void withdrawHandled(runners.flatMap(r => (r.id || id) ? [{ runner: r.id || id, ids: ids(r.items) }] : []))
        return JSON.parse(project.needs(JSON.stringify({ runners }))) as TopicRead
      }
      if (topic.kind === 'agents' || topic.kind === 'ticketAgents') {
        const [terminals, needs] = await fleet()
        const control = runner.may_operate?.() ?? true
        const whose = topic.kind === 'agents' ? { workspace: topic.workspace } : { ticket: topic.ticket }
        let steps: Steps | null = null
        if (project.engineSteps && topic.kind === 'agents') {
          // News no read has taken up: the list was closed when it came.
          const held = engine.get(topic.workspace)
          if (held?.stale && !held.reading && !held.failed) held.gap = {}
          steps = readSteps(topic.workspace)
        }
        const request = JSON.stringify({ ...whose, control, terminals: JSON.parse(terminals), needs: JSON.parse(needs), ...(steps?.agents?.length && { engine: steps.agents }) })
        const read = JSON.parse(project.agents(request)) as TopicRead
        // Steps never read, not since a read of them failed, or none held from before news nothing followed.
        return steps && (!steps.agents || steps.failed || (steps.gap && !steps.agents.length)) ? { ...read, partial: true } : read
      }
      if (topic.kind === 'thread') return rows(topic.terminal, undefined, NEWEST_ROWS)
      if (topic.kind === 'ticket') return ticket(topic)
      if (topic.kind === 'chats') return chats()
      if (topic.kind === 'changed') return runner.glacierChanged ? JSON.parse(await runner.glacierChanged(topic.ticket, topic.worktree)) as TopicRead : nothing()
      if (topic.kind === 'board') return topic.tab ? board.tab(topic.workspace, topic.tab) : board.first(topic.workspace)
      if (topic.kind === 'search') return board.search(topic.workspace)
      if (topic.kind === 'landings') return landings.read(topic.workspace)
      if (topic.kind === 'plan') return plan.read(topic.workspace)
      return nothing()
    },
    async follow(topic, after) {
      if (topic.kind === 'chats' && runner.glacierChats) return JSON.parse(await runner.glacierChats(after, FOLLOW_WAIT_MS)) as { changes: TopicRead['changes']; after: string }
      if (topic.kind !== 'thread' || !runner.agentRowsFollow || !project.rowsFollow) return null
      const [epoch, rev] = after.split(':').map(Number)
      const answer = await runner.agentRowsFollow(topic.terminal, epoch, rev, FOLLOW_WAIT_MS)
      return JSON.parse(project.rowsFollow(answer, topic.terminal, epoch)) as { changes: TopicRead['changes']; after: string } | null
    },
    local: topic => (topic.kind === 'board' && !topic.tab ? board.local(topic.workspace)
      : topic.kind === 'landings' ? landings.local(topic.workspace) : null),
    async older(topic, before) {
      if (topic.kind === 'board' && topic.tab) return board.older(topic.workspace, topic.tab, before)
      if (topic.kind === 'ticket') {
        const target = at(topic.runner ?? '')
        if (!target?.glacierNotes) throw new Error('closed')
        return JSON.parse(await target.glacierNotes(topic.id, before)) as { changes: TopicRead['changes']; more: string | null }
      }
      if (topic.kind === 'landings') return landings.older(topic.workspace, before)
      if (topic.kind === 'plan') return plan.older(topic.workspace)
      if (topic.kind !== 'thread') return { changes: {}, more: null }
      const page = await rows(topic.terminal, Number(before), OLDER_ROWS)
      return { changes: page.changes, more: page.more ?? null }
    },
    async file(terminal, file) {
      const read = file.from === 'image' ? runner.agentImage : runner.agentFile
      if (!read) throw new Error('unsupported')
      return read.call(runner, terminal, file.row, file.index)
    },
    repairs: (at, failed) => landingCall<Repair[]>('landing.repairs', at, { failed }),
    async repair(at, repair, reason) {
      const press = repair && { item: repair.item, kind: repair.kind, guard: repair.guard, reason: reason ?? null }
      const outcome = await (press ? landingCall<Outcome>('landing.repair', at, { press }) : landingCall<Outcome>('landing.retry', at, {}))
      landings.again(at.workspace)
      return outcome
    },
    async boxDraft(terminal) {
      if (!runner.boxDraft) throw new Error('unsupported')
      return runner.boxDraft(terminal)
    },
    limits: () => (runner.composeLimits ? JSON.parse(runner.composeLimits()) as Limits : null),
    async takeOver(terminal) {
      const state = await lease(terminal, 'take-over')
      if (!state?.writable) return false
      writing(terminal)
      return true
    },
    watchWriter(terminal, told) {
      // What the last connection said of a terminal this one doesn't watch is no longer known.
      if (!writtenTo.has(terminal) || !runner.terminal_writer) told(UNTAKEN)
      if (!runner.terminal_writer || !runner.on_terminal_writer_change) return () => {}
      const feed = writerFeed(runner as WriterSource)
      let live = true
      let letGo: (() => void) | null = null
      // Reads one at a time, so the last answer told is the newest.
      let queue = Promise.resolve()
      let retry: ReturnType<typeof setTimeout> | undefined
      let retryMs = LEASE_RETRY_MS
      // A failed watch is tried again as one, or the runner never tells this connection anything.
      let owed: 'status' | 'watch' = 'status'
      // Watch registers this connection with the runner, but takes an empty lease too: so only once this pane has
      // written (on this connection or one it replaces), and never on another device's news. From then the pane holds
      // both, so another page of this connection that closes doesn't end them.
      const read = (action: 'status' | 'watch'): void => {
        if (action === 'watch') letGo ??= feed.hold(terminal)
        queue = queue.then(async () => {
          if (!live) return
          try {
            const state = await lease(terminal, action)
            retryMs = LEASE_RETRY_MS
            if (action === 'watch') owed = 'status'
            // An empty lease is the next sender's, so nobody has taken the terminal from this device.
            if (live && writtenTo.has(terminal)) told(!state || state.action?.intent === 'claim' || (state.why === 'writer_busy' && wentTo.has(terminal)) ? UNTAKEN : state)
          } catch (error) {
            // Nothing else reads a lease that hasn't moved. A closed connection's replacement starts its own watch.
            if (!live || !writtenTo.has(terminal) || (error as Error).message === 'closed') return
            if (action === 'watch') owed = 'watch'
            clearTimeout(retry)
            retry = setTimeout(() => read(owed), retryMs)
            retryMs = Math.min(retryMs * 2, LEASE_RETRY_CEILING_MS)
          }
        })
      }
      const stop = feed.listen((moved, ours) => {
        if (writtenTo.has(terminal) && (moved === null || moved === terminal)) read(ours ? 'watch' : 'status')
      })
      read(writtenTo.has(terminal) ? 'watch' : 'status')
      return () => {
        live = false
        clearTimeout(retry)
        letGo?.()
        stop()
      }
    },
    async write(action) {
      const done = await writes[action.action]?.(action as never)
      if (done === undefined) throw new Error('unsupported')
    },
    // Whose link this is: a message waiting for one runner goes over no other's (ov-2239).
    runner: id,
    // The runner's terminals can move with no event of theirs: tmux out of reach reads as none, and its return says
    // nothing (ov-1778). The page asks the Agents list to read them again then, as a fleet change would.
    reread: () => heard?.(JSON.stringify({ kind: 'fleet_changed' })),
  }
}

/// A page's links, one after another: `runnerLink` for each connection it puts in front. They share the terminals the
/// pane has written to, so a link made again (a runner behind it came or went) or over the connection that replaces a
/// lost one watches those terminals' input from the start, and says who has it now (ov-2034).
export function runnerLinks(project: Projections): (runner: LinkedRunner, beside?: readonly Beside[], name?: string, id?: string) => ReturnType<typeof runnerLink> {
  const writtenTo = new Set<string>()
  return (runner, beside, name, id) => runnerLink(runner, project, beside, name, id, writtenTo)
}
