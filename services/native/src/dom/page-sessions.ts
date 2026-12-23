/// The session's half of a ticket's embedded pages (ov-2072), in the hidden
/// component (GlacierCore.tsx) beside the session itself: runner/pages.ts's
/// calls over fc-web's `WebRunner`. A refusal comes back as the core's words.
///
/// Only type imports, bar the web client's own: the Node tests load this file.

import { writerFeed } from '@farcooler/web-client/runner-events'
import { WorkflowSessionPort, type WorkflowAction } from '@farcooler/web-client/workflow-session'
import type { WebPane, WebRunner } from 'fc-web'
import type { Heard, PageCall, Said } from '../runner/pages'
import { fromBase64, toBase64 } from '../runner/wire'

interface Size { columns: number; rows: number }
interface Stream { terminal: string; pane: WebPane | null; over: boolean; before: Size | null; fitted: Size | null }
interface Offer { item: string; action: WorkflowAction }
interface Asked {
  terminal: string; stream: string; page: string; data: string; columns: number; rows: number; action: string
  workspace: string; ticket: string; request: string; guard: string
}

export interface PageWords {
  terminal(error: unknown): string
  review(error: unknown): string
  approved(raw: string): string
}

export function pageSession(runner: WebRunner, tell: (heard: Heard) => void, words: PageWords, storage: Pick<Storage, 'getItem' | 'setItem'>) {
  const streams = new Map<string, Stream>()
  const sizes = new Map<string, Size>()
  /// The terminals a page uses the writer lease of. The orchestrator's composer uses this session's leases too, so one
  /// is given up only when neither does (`writerFeed`).
  const holds = new Map<string, () => void>()
  /// The approval the runner's last reading of each ticket's changes offered: the only one its page may take, since a
  /// page draws what agents wrote. Which item it is on is the runner's word, never the page's.
  const offers = new Map<string, Offer | null>()
  const offerOf = (workspace: string, ticket: string): string => JSON.stringify([workspace, ticket])
  let deaf: (() => void) | null = null
  let open = true
  // This page is the only one at this journal, so its turns are a queue; the web's are a lock between tabs.
  let turn: Promise<unknown> = Promise.resolve()
  const approvals = new WorkflowSessionPort(() => open ? { account: 'local', host: 'runner', session: runner } : null, storage, (_key, body) => {
    const mine = turn.then(body, body)
    turn = mine.catch(() => {})
    return mine
  })

  const release = async (terminal: string): Promise<void> => {
    holds.get(terminal)?.()
    holds.delete(terminal)
    if (!holds.size) { deaf?.(); deaf = null }
    if (runner.terminal_writer_supported() && !writerFeed(runner).held(terminal)) await runner.terminal_writer(terminal, 'release')
  }
  const detach = (id: string, giveBack: boolean): void => {
    const stream = streams.get(id)
    if (!stream) return
    streams.delete(id)
    stream.over = true
    const { pane, before, fitted } = stream
    // The page puts the terminal back to its size as it goes; one that went without a word left it as it had it.
    if (giveBack && before && fitted && (before.columns !== fitted.columns || before.rows !== fitted.rows)) pane?.resize(before.columns, before.rows).catch(() => {})
    pane?.close()
    pane?.free()
  }
  const paneOf = (id: string): WebPane => {
    const pane = streams.get(id)?.pane
    if (!pane) throw new Error('closed')
    return pane
  }

  const calls: Record<PageCall, (asked: Asked) => Promise<string>> = {
    async pageTerminals({ terminal }) {
      const all = JSON.parse(await runner.terminals()) as (Size & { id: string })[]
      const own = all.filter(each => each.id === terminal)
      if (own[0]) sizes.set(terminal, { columns: own[0].columns, rows: own[0].rows })
      return JSON.stringify(own)
    },
    async pageAttach({ terminal, stream: id }) {
      const stream: Stream = { terminal, pane: null, over: false, before: sizes.get(terminal) ?? null, fitted: null }
      streams.set(id, stream)
      try {
        const pane = await runner.attach(terminal,
          bytes => { if (!stream.over) tell({ kind: 'output', stream: id, data: toBase64(bytes) }) },
          () => { if (!stream.over) tell({ kind: 'output', stream: id, data: null }) })
        // The page went on while it attached.
        if (stream.over) { pane.close(); pane.free() } else stream.pane = pane
      } catch (error) {
        streams.delete(id)
        throw error
      }
      return ''
    },
    async pageWrite({ stream, data }) {
      await paneOf(stream).write(fromBase64(data))
      return ''
    },
    async pageResize({ stream, columns, rows }) {
      const pane = paneOf(stream)
      streams.get(stream)!.fitted = { columns, rows }
      await pane.resize(columns, rows)
      return ''
    },
    async pageDetach({ stream }) {
      detach(stream, false)
      return ''
    },
    async pageWriter({ terminal, action }) {
      if (!runner.terminal_writer_supported()) return 'null'
      if (action === 'release') { await release(terminal); return 'null' }
      if (!holds.has(terminal)) {
        holds.set(terminal, writerFeed(runner).hold(terminal))
        deaf ??= writerFeed(runner).listen((moved, ours) => { if (!ours) tell({ kind: 'writer', terminal: moved }) })
      }
      const out = await runner.terminal_writer(terminal, action)
      if (action !== 'status' && (JSON.parse(out) as { writable?: boolean } | null)?.writable) writerFeed(runner).moved(terminal)
      return out
    },
    async pageLeave({ page, terminal }) {
      for (const id of [...streams.keys()]) if (id.startsWith(page)) detach(id, true)
      if (holds.has(terminal)) await release(terminal)
      return ''
    },
    async pageReview({ workspace, ticket, request }) {
      const raw = await runner.web_review(workspace, ticket, request)
      // Only a reading of the changes says; a file's, a folder's and a check's have no word on it.
      const view = JSON.parse(raw) as { approval?: Offer | null } | null
      if (view && 'approval' in view) offers.set(offerOf(workspace, ticket), view.approval ?? null)
      return raw
    },
    async pageApprove({ workspace, ticket, guard }) {
      const offer = offers.get(offerOf(workspace, ticket))
      if (!offer || offer.action.guard !== guard) throw Object.assign(new Error('refused'), { what: 'review_stale' })
      // The journal takes only an action it has just read. What it reads is every run's, so none of it goes to the page.
      await approvals.read(workspace)
      return words.approved(await approvals.dispatch(workspace, offer.item, offer.action))
    },
  }
  return {
    async ask(call: PageCall, asked: Asked): Promise<Said> {
      try {
        return { out: await calls[call](asked) }
      } catch (error) {
        return { said: (call === 'pageReview' || call === 'pageApprove' ? words.review : words.terminal)(error) }
      }
    },
    close() {
      open = false
      deaf?.()
      for (const id of [...streams.keys()]) detach(id, false)
    },
  }
}
