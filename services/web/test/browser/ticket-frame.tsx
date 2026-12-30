/// A ticket's page for frame-harness.tsx (ov-1757), with the content ov-1751
/// drew: ov-1743 and its agent, its notes, its brief, its terminal and its
/// changes. The page, the terminal and the review are the app's own modules
/// (glacier-ticket.tsx, ticket-terminal.ts, ticket-review.ts); only the
/// runner is scripted. The words are the wasm core's. frame-harness.tsx finds
/// it on `window`, so its other checks load neither this nor the wasm.

import init, { glacierTicketWords, terminalInputChange, terminalKeyAction } from 'fc-web'
import type { ReactNode } from 'react'

import type { MemoryRunner, Route } from '../../src/client/glacier/app'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { Navigator } from '../../src/client/glacier/shell/navigator'
import { TicketPage, type TicketDeps } from '../../src/client/glacier-ticket'
import { TerminalPage } from '../../src/client/glacier/screens/TerminalPage'
import { ShellStore } from '../../src/client/shell/store'
import { mountTicketReview } from '../../src/client/ticket-review'
import { mountTicketTerminal } from '../../src/client/ticket-terminal'
import type { ThreadWords } from '../../src/client/glacier/app'

const min = 60_000

await init({ module_or_path: '/farcooler_web.wasm' })
const words = JSON.parse(glacierTicketWords()) as TicketDeps['words']

const TABS = [{ id: 'activity', label: 'Activity' }, { id: 'terminal', label: 'Terminal' }, { id: 'brief', label: 'Brief' }, { id: 'changes', label: 'Changes' }]
/// In the words of the core's `glacier_ticket::brief`, which projects it in the app.
const BRIEF: Entity<'page'>['brief'] = [
  { id: 'intent', title: 'Intent', lines: ['One place to talk to the orchestrator, beside every page: its answers as plain text, its questions as cards you can answer in place, and each landing as one line.'] },
  { id: 'acceptance', title: 'Done when', criteria: [
    { text: 'A question shows its whole text, the recommended answer first', met: true },
    { text: 'A landing is one line, with its changes a press away', met: true },
    { text: 'The answers stay on one row at 456 px', met: false },
  ] },
  { id: 'constraints', title: 'Constraints', lines: ['Words come from the Rust core', 'Tokens and components from ov-1741 only'] },
  { id: 'labels', title: 'Labels', lines: ['web, glacier'] },
  { id: 'waiting', title: 'Waiting on', lines: ['Nothing.'], quiet: true },
]
const REVIEW = { files: 'Files', changes: 'Changes', loading: 'Loading…' }

function push(runner: MemoryRunner, now: number): void {
  const page = (id: string, title: string, extra: Partial<Entity<'page'>> = {}): Entity<'page'> => ({
    id, v: 1, key: id, title, glyph: 'run', state: 'In progress', live: true, control: true, since: { at: now - 38 * min, ago: 'started {age} ago', now: 'started just now' },
    workspace: 'w', tabs: TABS, brief: BRIEF, seen: now, ...extra,
  })
  const note = (ticket: string, id: string, ago: number, text: string, extra: Partial<Entity<'note'>> = {}): Entity<'note'> =>
    ({ id, v: 1, ticket, at: now - ago * min, text, by: 'Note · progress', ...extra })
  runner.keepHistory({ kind: 'ticket', id: 'ov-1743' }, 'note', Array.from({ length: 30 }, (_, i) => note('ov-1743', `old${i}`, 3000 - i, `An older note ${i + 1}`)))
  runner.push({ kind: 'ticket', id: 'ov-1743' }, {
    page: { put: [page('ov-1743', 'Web: the orchestrator pane, its questions and landings', { branch: 'ov-1743-orch-pane', worktree: 'wt-1743', review: REVIEW })] },
    note: { put: [note('ov-1743', 'n1', 21, 'Step 2 of 8 done: the core sends a question as its own row, with the recommended answer marked', { done: true })] },
  })
  runner.push({ kind: 'changed', ticket: 'ov-1743', worktree: 'wt-1743' }, { changed: { put: [{ id: 'ov-1743', v: 1, files: 6 }] } })
  runner.push({ kind: 'ticket', id: 'ov-1742' }, { page: { put: [page('ov-1742', 'Web: the Glacier shell, sidebar and keyboard map')] } })
  runner.push({ kind: 'ticket', id: 'ov-1747' }, { page: { put: [page('ov-1747', 'Tests: the dead-hold test stops flaking on a loaded host', { branch: 'ov-1747-dead-hold' })] } })
  runner.push({ kind: 'ticket', id: 'ov-1737' }, {
    page: { put: [page('ov-1737', 'Tests: the many-accounts connect test passes under load', { glyph: 'done', state: 'Landed', live: false, since: { at: now - 420 * min, ago: 'landed {age} ago', now: 'landed just now' } })] },
    note: { put: [note('ov-1737', 'l1', 430, 'Both connects wait for the daemon’s own ready line')] },
  })
  // Seen by a browser that may only look.
  runner.push({ kind: 'ticket', id: 'ov-1745' }, {
    page: { put: [page('ov-1745', 'Landing: retry candidates\' CI like main\'s', { glyph: 'done', state: 'Landed', live: false, control: false, tabs: TABS.filter(tab => tab.id === 'activity' || tab.id === 'brief') })] },
    note: { put: [note('ov-1745', 'r1', 400, 'A failed candidate is tried once more')] },
  })
  runner.push({ kind: 'ticket', id: 'ov-none' }, { page: { put: [{ id: 'ov-none', v: 1, key: '', title: '', glyph: 'todo', state: '', tabs: [], brief: [], missing: 'No ticket on this runner has the key in this link.' }] } })

  // ov-2033: open, with nobody on it. Only for the check that opens it, as below.
  if (location.search.includes('ov-1760')) {
    runner.push({ kind: 'ticket', id: 'ov-1760' }, { page: { put: [page('ov-1760', 'Web: start an agent here', { glyph: 'todo', state: 'To do', live: false, worktree: 'wt-1760', start: {
      label: 'Start agent', agent: 'Agent', agents: [{ id: 'claude', label: 'Claude Code · Not Installed', unavailable: true }, { id: 'codex', label: 'Codex' }, { id: 'cursor', label: 'Cursor' }],
    } })] } })
  }

  // Two agents on one ticket, the older listed first: both running on ov-1750, both stopped on ov-1752. Only for the
  // checks that open them, so the sidebar the others read (and the screenshots) is ov-1751's.
  const several = ['ov-1750', 'ov-1752'].find(id => location.search.includes(id))
  if (several) {
    const n = several.slice(3)
    runner.push({ kind: 'ticket', id: several }, { page: { put: [page(several, 'Web: built twice')] } })
    const stopped = several === 'ov-1752' ? { stopped: { state: 'Failed', restart: { label: 'Restart', name: 'Restart this agent' } } } : {}
    const on = (id: string, label: string, rank: number): Entity<'agent'> => ({ id, v: 1, terminal: `t-${id}`, label, glyph: 'run', rank, ticket: several, doing: 'Building', ...stopped })
    runner.push({ kind: 'agents', workspace: 'w' }, { agent: { put: [on(`a${n}`, 'First builder', 6), on(`b${n}`, 'Second builder', 7)] } })
    for (const [id, says] of [[`a${n}`, 'The first builder’s words.'], [`b${n}`, 'The second builder’s words.']]) {
      runner.push({ kind: 'thread', terminal: `t-${id}` }, { row: { put: [
        { id: `${id}-turn`, v: 1, thread: `t-${id}`, ord: 0, kind: 'turn', text: 'Build it.', turn: true, working: !stopped.stopped, at: now - 5 * min },
        { id: `${id}-says`, v: 1, thread: `t-${id}`, ord: 1, kind: 'prose', text: says, at: now - 4 * min },
      ] } })
    }
  }

  const t = 't-a1743'
  const row = (id: string, ord: number, ago: number, kind: Entity<'row'>['kind'], text: string, extra: Partial<Entity<'row'>> = {}): Entity<'row'> =>
    ({ id, v: 1, thread: t, ord, kind, text, at: now - ago * min, ...extra })
  runner.keepHistory({ kind: 'thread', terminal: t }, 'row', Array.from({ length: 900 }, (_, i) => i % 5
    ? row(`h${i}`, i, 4000 - i * 4, 'tool', `test/part-${i}.ts`, { icon: 'file-text', verb: 'Read', state: 'ok', detail: { name: 'Read', result: `line ${i}` } })
    : row(`h${i}`, i, 4000 - i * 4, 'prose', `Part ${i} reads as it did.`)))
  runner.push({ kind: 'thread', terminal: t }, { row: { put: [
    row('a0', 10_000, 38, 'turn', 'Build the orchestrator pane: its questions and landings.', { turn: true, working: true }),
    row('a1', 10_001, 36, 'tool', 'chat-draw.ts, chat-rows.ts and ov-1746\'s pane markup', { icon: 'file-text', verb: 'Read', state: 'ok', detail: { name: 'Read', result: 'export function drawRow(row: Row) {' } }),
    row('a2', 10_002, 15, 'prose', 'The question card needs the answer buttons in one row, so I\'m putting the recommended answer first and the rest after it in the runner\'s order. "Reply…" stays a ghost button at the end.'),
    row('a3', 10_003, 9, 'tool', 'chat-draw.ts, chat.css, question.test.ts', { icon: 'pencil', verb: 'Edited', state: 'ok' }),
    row('a4', 10_004, 4, 'tool', 'npm test -- chat', { icon: 'square-terminal', verb: 'Ran', state: 'fail', detail: { name: 'Bash', result: '✓ 41 passed  ✗ 1 failed\n  question card › keeps its answers on one row at 456 px' } }),
    row('a5', 10_005, 2, 'prose', 'One layout test fails: with four answers the row wraps at 456 px. I\'ll let "Reply…" wrap to its own line rather than shrink the buttons.'),
    row('a6', 10_006, 0, 'tool', 'chat.css', { icon: 'pencil', verb: 'Edited', state: 'run', doing: 'Editing chat.css' }),
  ] } })
}

/// What the checks read: how many terminals are attached now, and have been, and the last one; what was typed; what the menu asked for.
const told = { attached: 0, attaches: 0, terminal: '', typed: '', asked: [] as string[] }

const SCREEN = '\x1b[32m✓\x1b[0m chat › question card › renders the recommended answer as primary\r\n\x1b[32m✓\x1b[0m chat › question card › answers by number on a focused card\r\n' +
  '\x1b[32m✓\x1b[0m chat › landing line › opens the landing\'s changes\r\n\x1b[32m✓\x1b[0m chat › landing line › never raises a toast\r\n' +
  '  \x1b[31m✗ chat › question card › keeps its answers on one row at 456 px\x1b[0m\r\n\r\n    Expected row count: 1\r\n    Received row count: 2\r\n\r\n' +
  '      at question.test.ts:88:31\r\n\r\nTests:  \x1b[31m1 failed\x1b[0m, \x1b[32m41 passed\x1b[0m, 42 total\r\nTime:   3.84 s\r\n\r\n' +
  '⏺ One layout test fails: with four answers the row wraps\r\n  at 456 px. I\'ll let "Reply…" wrap to its own line rather\r\n  than shrink the buttons.\r\n\r\n> '

const DIFF = {
  title: '', branch: 'ov-1743-orch-pane', summary: '6 files · +214 −38', empty: 'No changes.', refresh: 'Refresh', marks: {},
  position: { comparison: 'branch', candidate: 'c1', file: 'src/client/chat.css', from: 0, line: '' },
  comparisons: [{ label: 'Branch', selected: true, position: { comparison: 'branch', candidate: 'c1', file: '', from: 0, line: '' } }],
  files: ['src/client/chat.css', 'src/client/chat-draw.ts', 'test/question.test.ts'].map(path => ({ path, stats: '+12 −3', position: { comparison: 'branch', candidate: 'c1', file: path, from: 0, line: '' } })),
  mark: { label: 'Mark reviewed', edit: { action: 'review', reviewed: true } },
}
const wasm = {
  terminals: async () => JSON.stringify(['t-a1743', 't-a1750', 't-b1750'].map(id => ({ id, columns: 80, rows: 24 }))),
  attach: async (terminal: string, write: (bytes: Uint8Array) => void) => {
    told.attached++
    told.attaches++
    told.terminal = terminal
    setTimeout(() => write(new TextEncoder().encode(SCREEN)), 0)
    let open = true
    return {
      write: async (bytes: Uint8Array) => void (told.typed += new TextDecoder().decode(bytes)),
      resize: async () => {},
      close: () => { if (open) told.attached--; open = false },
      free: () => {},
    }
  },
  terminal_writer_supported: () => true,
  terminal_writer: async () => JSON.stringify({ writable: true, label: 'Writer', reason: '', action: null }),
  on_terminal_writer_change: () => {},
  web_review: async (_workspace: string, _ticket: string, request: string) => {
    const asked = JSON.parse(request)
    if (asked.view !== 'changes') return JSON.stringify({ title: '', path: asked.path, root: 'ov-1743-orch-pane', refresh: 'Refresh', entries: [{ label: 'src', kind: 'Folder', view: 'directory', path: 'src' }, { label: 'README.md', kind: 'File', view: 'file', path: 'README.md' }] })
    const file = asked.position?.file || DIFF.position.file
    const line = (id: string, sign: string, kind: string, text: string, n: number) => ({ id, label: `Line ${n}`, kind, sign, text, noNewline: false, newNumber: n, position: { ...DIFF.position, file, line: id }, comments: [] })
    return JSON.stringify({ ...DIFF, position: { ...DIFF.position, file }, diff: { hunks: [{ header: `@@ ${file} @@`, lines: [
      line('a', ' ', '', '.answers {', 1), line('b', '+', 'added', '  flex-wrap: wrap;', 2), line('c', ' ', '', '}', 3),
    ] }] } })
  },
}

const ticketStore = new ShellStore()
ticketStore.set({ space: 'w' })
ticketStore.handle({
  openWorktree: id => told.asked.push(`worktree ${id}`),
  tool: tool => told.asked.push(`tool ${tool}`),
  mountTerminal(host, at) {
    const view = mountTicketTerminal(host, at.terminal, { current: () => wasm as never, failure: error => error.message, rules: { inputChange: terminalInputChange, keyAction: terminalKeyAction } }, at)
    return () => view.dispose()
  },
  mountChanges(host, at) {
    const view = mountTicketReview(host, at, {
      current: () => wasm as never, failure: error => error.message, approvalResult: raw => raw, workflow: {} as never, storageKey: 'harness:review:',
    })
    return () => view.dispose()
  },
})

function Frame(props: { route: Route; nav: Navigator; phone: boolean; thread: ThreadWords; age(ms: number): string; holdPane(hold: boolean): void }): ReactNode {
  const { route, nav } = props
  const board: Route = { ...route, ticket: null, tab: null, agent: null }
  // The same agent on a page of its own, as one with no ticket has.
  if (location.search.includes('own-page')) {
    const term = { id: 't-a1743', title: 'The orchestrator pane', state: 'Working', access: '', agent: true, orchestrator: false, attach: true, notice: '', rename: null, close: null, recover: null }
    return <TerminalPage term={term} tab="activity" onTab={() => {}} words={words} thread={props.thread} crumb={{ label: 'Agents', go: () => {} }} back={{ label: 'Back', go: () => {} }} phone={props.phone} age={props.age} terminal={() => null} />
  }
  return <TicketPage key={route.ticket} deps={{ words, age: props.age }} store={ticketStore} thread={props.thread} ticket={route.ticket!} tab={route.tab}
    onTab={tab => nav.go({ ...route, tab })} agent={route.agent} onTerminal={terminal => nav.go({ ...route, tab: 'terminal', agent: terminal })} crumb={{ label: 'Board', href: nav.href(board), go: () => nav.go(board) }} back={{ label: 'Back', go: () => { nav.back(route) } }}
    phone={props.phone} href={key => `${location.origin}/?ticket=${key}`} holdPane={props.holdPane} onReply={need => told.asked.push(`reply ${need.id}`)}
    notTaken={() => 'That answer didn’t reach the runner.'} notStopped={() => 'The agent didn’t stop.'} />
}

const harness = { push, told, Frame }
export type TicketHarness = typeof harness
Object.assign(window, { __ticketFrame: harness })
await import('./frame-harness')
