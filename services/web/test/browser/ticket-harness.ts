/// ticket-key-part.mjs's page (ov-1613): a terminal, the keyboard shortcuts
/// and ticket cards, wired as app.ts wires them, over the real wasm core. Only the runner is scripted; `?viewer` is one this browser watches.

import { Terminal } from '@xterm/xterm'
import init, { terminalInputChange, terminalKeyAction, ticketHits, ticketWords, webShortcuts } from 'fc-web'
import { TicketBook } from '../../src/client/ticket-book'
import { shell } from '../../src/client/shell/store'
import { Shortcuts } from '../../src/client/shortcuts'
import { mountTicketTerminal } from '../../src/client/ticket-terminal'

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
const host = document.createElement('div')
host.id = 'terminal'
host.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column;background:var(--terminal)'
document.body.append(host)
shell.set({ screen: 'work' })
const book = new TicketBook(() => runner, (held, lines) => ticketHits(held, JSON.stringify(lines), 'delivery'))
const mount = (at: HTMLElement) => mountTicketTerminal(at, 'build', {
  current: () => runner as any,
  failure: ({ message }) => message,
  rules: { inputChange: terminalInputChange, keyAction: terminalKeyAction },
  tickets: {
    words: JSON.parse(ticketWords()),
    hits: lines => book.hits(lines),
    href: hit => `/?workspace=${hit.workspace}&view=board&ticket=${hit.task}`,
    open: hit => void state.opened.push(hit.task),
  },
}, { size: () => {}, typing: () => {}, note: () => {} })
const view = mount(host)
const shortcuts = new Shortcuts(`ticket-part-${viewer}`, document.getElementById('shortcuts') as HTMLDialogElement, webShortcuts,
  () => ({ page: 'terminal', workspace: true, start_work: null, screen: true, terminal: null }), () => {},
  effect => { if (effect.kind === 'tickets') view.listTickets() })

Object.assign(window, {
  __ticket: {
    state,
    size: () => ({ columns: term!.cols, rows: term!.rows }),
    print: (text: string) => output(new TextEncoder().encode(text)),
    /// A second terminal, closed in the task that opened it.
    flash: () => {
      const at = document.createElement('div')
      document.body.append(at)
      mount(at).dispose()
      at.remove()
    },
    run: (command: any) => shortcuts.run(command),
  },
})
