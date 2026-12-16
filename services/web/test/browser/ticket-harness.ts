/// ticket-key-part.mjs's page (ov-1613): the page's panes, layout shortcuts,
/// terminal and ticket cards, wired as app.ts wires them, over the real wasm
/// core. Only the runner is scripted; `?viewer` is one this browser watches.

import { Terminal } from '@xterm/xterm'
import init, { ticketHits, ticketWords, workspaceLayout } from 'fc-web'
import { TicketBook } from '../../src/client/ticket-book'
import { WorkspaceLayout } from '../../src/client/workspace-layout'
import { WorkspacePanes } from '../../src/client/workspace-panes'
import { harnessShell, runnerNamed } from './harness-shell'

const viewer = new URLSearchParams(location.search).has('viewer')
const LONG = 'Web: hovering a ticket key in a terminal shows its card, however long the title the person gave it, ' +
  'anAbsurdlyLongUnbrokenIdentifierThatNobodyCanWrapAnywhere_atAll_notEvenOnAPhoneHeldUpright'
const card = (title: string, status: string, task: string, workspace = 'delivery') => ({ title, status, task, workspace })
const index = {
  cards: {
    'ov-1613': [card(LONG, 'In Progress', 'task-1')],
    'bil2-30': [card('Billing: refunds post once', 'Done', 'task-2', 'billing')],
    't-4': [card('Tidy the logs', 'To Do', 'task-3')],
    ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`zz-${i + 1}`, [card(`${LONG} (${i + 1})`, 'Backlog', `z-${i + 1}`)]])),
  },
}

const state = { reads: 0, fails: false, sent: '', opened: [] as string[] }
let output: (bytes: Uint8Array) => void = () => {}
const runner = {
  ticketIndex: async () => {
    if (state.fails) throw new Error('closed')
    state.reads++
    return JSON.stringify(index)
  },
  terminals: async () => JSON.stringify([{ id: 'build', columns: 80, rows: 24 }]),
  attach: async (_: string, write: (bytes: Uint8Array) => void) => {
    output = write
    return {
      write: async (bytes: Uint8Array) => void (state.sent += new TextDecoder().decode(bytes)),
      resize: async () => {},
      close: () => {},
      free: () => {},
    }
  },
  terminal_writer_supported: () => true,
  terminal_writer: async () => JSON.stringify(viewer
    ? { writable: false, label: 'Viewer', reason: 'Another browser is typing.', action: null }
    : { writable: true, label: 'Writer', reason: '', action: null }),
  on_terminal_writer_change: () => {},
}

// The check asks the terminal how many cells it shows: a watched one never
// tells the runner.
let term: Terminal | undefined
const open = Terminal.prototype.open
Terminal.prototype.open = function (this: Terminal, host: HTMLElement) {
  term = this
  open.call(this, host)
}

await init({ module_or_path: '/farcooler_web.wasm' })
harnessShell({ runner: { ...runnerNamed('studio'), health: 'Connected', runtime: '' }, page: 'terminals' })
const book = new TicketBook(() => runner, (held, lines) => ticketHits(held, JSON.stringify(lines), 'delivery'))
const panes = new WorkspacePanes(`ticket-part-${viewer}`, 'studio', { max: 7 }, () => runner as any, () => {}, () => {}, {
  words: JSON.parse(ticketWords()),
  hits: lines => book.hits(lines),
  href: hit => `/?workspace=${hit.workspace}&view=board&ticket=${hit.task}`,
  open: hit => void state.opened.push(hit.task),
})
const layout = new WorkspaceLayout(`ticket-part-${viewer}`, 'studio', workspaceLayout, (view, intent) => {
  panes.render(view, intent === 'open')
}, effect => {
  if (effect.kind === 'tickets') panes.listTickets(effect.slot)
  else if (effect.kind === 'focus') panes.focus(effect.slot, false)
})
const terminal = { id: 'build', title: 'Build', sidebarTitle: 'Build', sidebarBadge: null, live: true, lost: false, agent: false, running: true, state: 'running', access: '', attach: true, attachNote: '', rename: null, close: null, recover: null }
layout.contextFor('delivery', 'terminals', {
  workspace: 'delivery', workspaces: [{ id: 'delivery', name: 'Delivery' }], missingTerminal: false, create: null, start: null, labels: { open: 'New Terminal' }, terminals: [terminal],
} as any, null)

Object.assign(window, {
  __ticket: {
    state,
    size: () => ({ columns: term!.cols, rows: term!.rows }),
    print: (text: string) => output(new TextEncoder().encode(text)),
    run: (command: any) => layout.run(command),
  },
})
