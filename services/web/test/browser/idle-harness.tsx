// The page idle-part.mjs loads (ov-1762): Glacier's Board and orchestrator
// thread, and Needs you's topic, over the real wasm session to a real
// runner through `farcooler web`, with the push transport.
//
// The three `read`s stand in for the shared core's view models (R-112,
// ov-1742), as budget-fixture.mjs does: enough of one to draw a row, made
// from the calls the data plan names. What they fetch is real.

import { createPortal } from 'react-dom'

import init, { connectLocal, type WebRunner } from 'fc-web'

import { localSession, openWire } from '../../src/client/local'
import { Board, mountGlacier, PushTransport, Thread, type PushLink } from '../../src/client/glacier/app'

declare const __WASM__: string

/// An entity's version, from its content: it only has to differ when it does.
const version = (value: unknown) => {
  let hash = 0
  for (const char of JSON.stringify(value)) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return hash >>> 0
}
const rowOf = (terminal: string, row: any) => ({
  id: String(row.id), v: Number(row.rev ?? 1), thread: terminal, ord: Number(row.ord ?? 0),
  kind: 'prose' as const, text: JSON.stringify(row.kind ?? row).slice(0, 80),
})

/// The Board's words, as the core's `glacierBoardWords` says them (ov-1756).
const BOARD_WORDS = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', emptyTitle: {}, empty: {} }

/// What the runner's reads were, and what its events said, for the check.
const log = { reads: [] as string[], events: [] as string[] }

function linkOf(runner: WebRunner): PushLink {
  return {
    subscribe: listener => runner.subscribe((json: string) => {
      log.events.push(JSON.parse(json).kind)
      listener(json)
    }),
    async read(topic) {
      log.reads.push(topic.kind)
      if (topic.kind === 'needs') {
        const list = JSON.parse(await runner.needsYou())
        return { changes: { need: { put: list.items.map((item: any) => ({ id: item.id, v: version(item), text: item.question ?? '', since: 0,
          runner: '', group: 'yours', groupTitle: '', groupOrder: 0, rank: 0, key: '', title: '', about: '', body: '', counted: true, glyph: 'ask' as const, answers: [] })) } } }
      }
      if (topic.kind === 'board') {
        // The Board's own read (glacier-board-link.ts, ov-1756).
        const { summaries } = JSON.parse(await runner.boardSummary(topic.workspace, '{}'))
        const states: string[] = [...new Set<string>(summaries.map((each: any) => String(each.status)))]
        const group = states.map((state, order) => ({ id: state, v: 1, title: state, tab: 'all', tabTitle: 'Board', order }))
        const ticket = summaries.map((each: any, rank: number) =>
          ({ id: each.id, v: version(each), key: each.key, title: each.title, group: String(each.status), since: 0, rank }))
        return { changes: { group: { put: group }, ticket: { put: ticket } } }
      }
      const page = JSON.parse(await runner.agentRows(topic.terminal, undefined, 100))
      return { changes: { row: { put: page.rows.map((row: any) => rowOf(topic.terminal, row)) } }, after: `${page.epoch}:${page.rev}` }
    },
    async follow(topic, after) {
      if (topic.kind !== 'thread') return null
      const [epoch, rev] = after.split(':').map(Number)
      const next = JSON.parse(await runner.agentRowsFollow(topic.terminal, epoch, rev, 25_000))
      if (next.reset) return null
      return {
        changes: { row: {
          put: next.changes.filter((c: any) => c.row).map((c: any) => rowOf(topic.terminal, c.row)),
          drop: next.changes.filter((c: any) => c.kind === 'remove').map((c: any) => String(c.id)),
        } },
        after: `${next.epoch}:${next.rev}`,
      }
    },
    older: async () => ({ changes: {}, more: null }),
    write: async () => {},
  }
}

async function start() {
  const token = await localSession({
    fetch: (url, options) => fetch(url, options), storage: localStorage, location,
    replace: url => history.replaceState(null, '', url),
  })
  if (!token) throw new Error('no session')
  await init({ module_or_path: __WASM__ })
  const url = `ws://${location.host}/wire`
  const open = () => openWire(url, token, (to, protocols) => new WebSocket(to, protocols))
  const runner = await connectLocal(await open(), open, (cause: string) => console.error(`lost: ${cause}`), undefined)

  const workspaces = JSON.parse(await runner.workspaces())
  const workspace = workspaces[0]
  const terminal: string = workspace.orchestrator
  if (!terminal) throw new Error('the workspace has no orchestrator')

  const transport = new PushTransport({ after: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) } })
  const root = document.getElementById('root')!
  const glacier = mountGlacier(root, transport)
  transport.connect(linkOf(runner))
  glacier.sync.want({ kind: 'needs' })
  glacier.render(<>
    {createPortal(<Board workspace={workspace.id} title="Board" words={BOARD_WORDS} tab={null} onTab={() => {}} onOpen={() => {}} age={() => ''} />, document.getElementById('board')!)}
    {createPortal(<Thread terminal={terminal} label="Orchestrator" />, document.getElementById('thread')!)}
  </>)
  Object.assign(window, { __idle: {
    log,
    state: () => {
      const { server, topics } = glacier.store.read()
      return {
        topics: Object.fromEntries(Object.entries(topics).map(([key, topic]) => [key.split(':')[0], topic.status])),
        tickets: [...server.ticket.byId.values()].map(t => t.title),
        needs: server.need.byId.size,
      }
    },
  } })
}

void start().catch(error => console.error(String(error?.stack ?? error)))
