/// Today's client under the budget check (ov-1754): the Board screen
/// (board-screen.ts) and the orchestrator's chat (chat.ts) as app.ts mounts
/// them, over a stand-in runner that answers what the wasm session would:
/// the board's projection (`webBoard`, as crates/client/src/web_board.rs
/// makes it) and the runner's `agent.rows` pages of 100. Bytes are the JSON
/// each answer hands the page; the wire's own bytes, larger, are the probe's
/// (crates/client/examples/glacier_wire_probe.rs).

import init from 'fc-web'

import { mountBoard } from '../../src/client/board-screen'
import { ChatView } from '../../src/client/chat'
import { useConversationWords } from '../../src/client/chat-copy'
import words from '../../../../test/fixtures/conversation-words.json'
import { budgetPage, type Fixture } from './budget-page'
// @ts-expect-error a plain .mjs module, typed by use
import { webBoard } from './budget-fixture.mjs'

useConversationWords(request => JSON.stringify((words as Record<string, unknown>)[`apple_${JSON.parse(request).conversation.agent.toLowerCase()}`]))

const fixture: Fixture = await (await fetch('/fixture.json')).json()
const board = fixture.board!
const agentRows = fixture.agentRows!.map(r => JSON.parse(r.row))
let bytes = 0
const said = (text: string) => {
  bytes += text.length
  return text
}

const runner = {
  async board(): Promise<string> {
    return said(JSON.stringify(webBoard(board)))
  },
  async board_ticket(): Promise<string> {
    throw new Error('not in this check')
  },
  async board_intent(): Promise<void> {},
  async agentRows(_t: string, before: number | undefined, limit: number): Promise<string> {
    const end = before === undefined ? agentRows.length : agentRows.findIndex(r => r.ord >= before)
    const start = Math.max(0, end - (limit || 100))
    return said(JSON.stringify({ epoch: 1, rev: agentRows.length, moreBefore: start > 0, rows: agentRows.slice(start, end) }))
  },
  agentRowsFollow(): Promise<string> {
    // Nothing new: the runner holds the call (25 s at most), then answers empty.
    return new Promise(resolve => setTimeout(() => resolve(said(JSON.stringify({ epoch: 1, rev: agentRows.length, reset: false, changes: [] }))), 25_000))
  },
  composeLimits: () => JSON.stringify({ images: true, each: 1_000_000, total: 3_000_000 }),
}

await init({ module_or_path: '/farcooler_web.wasm' })

const boardRoot = document.getElementById('board')!
const screen = mountBoard({
  root: boardRoot,
  current: () => runner,
  failure: error => String(error),
  href: () => new URL(location.href),
  openTicket() {},
  openAgent() {},
  openWorktree() {},
  openActivity() {},
})

const threadHost = document.getElementById('thread')!
let chat: ChatView | null = null
let edits = 0

budgetPage({
  client: 'today',
  board: {
    show: () => screen.show(true, 'w', 'r'),
    hide: () => screen.show(false),
    firstRow: '.board-column li',
    scroller: '#board .board-columns',
    rows: () => document.querySelectorAll('#board li').length,
    lineCount: () => board.tasks.length,
  },
  thread: {
    show: () => {
      if (!chat) {
        const host = document.createElement('div')
        host.className = 'terminal-host'
        threadHost.append(host)
        chat = new ChatView(host, 'studio')
        void chat.attach(runner as never, 'seat', () => {}).then(() => chat!.show(true))
      } else chat.show(true)
    },
    hide: () => chat?.show(false),
    firstRow: '.chat-list > *',
    scroller: '#thread .chat-scroll',
    rows: () => document.querySelector('#thread .chat-list')?.childElementCount ?? 0,
    // Today a person pages back with Load Earlier Messages, 100 rows a press.
    loadAll: async () => {
      const older = () => document.querySelector<HTMLButtonElement>('#thread .chat-older')
      const deadline = performance.now() + 120_000
      while (older() && !older()!.hidden && performance.now() < deadline) {
        const before = document.querySelector('#thread .chat-list')!.childElementCount
        older()!.click()
        while (document.querySelector('#thread .chat-list')!.childElementCount === before && !older()!.hidden) {
          await new Promise(resolve => setTimeout(resolve, 5))
        }
      }
      return document.querySelector('#thread .chat-list')!.childElementCount
    },
  },
  // The runner changes `n` tickets; the Board shows them at its next poll,
  // which here is its Refresh button, pressed at once.
  edit(n: number) {
    edits++
    const done = board.tasks.filter(t => t.status === 'done').slice(0, n)
    for (const task of done) task.title = `${String(task.title).replace(/ · edit \d+$/, '')} · edit ${edits}`
    const refresh = [...document.querySelectorAll<HTMLButtonElement>('#board .board-actions button')].find(b => b.textContent === 'Refresh')
    refresh?.click()
  },
  append() {},
  bytes: () => bytes,
})
