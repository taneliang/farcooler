/// The stand-in runner's tickets (ov-2072): each ticket's page and notes, an
/// agent at work on one with its thread, and what its embedded pages ask for,
/// so the page is drawn without a runner. ov-1951 has it all: a running agent
/// that asks something, a terminal, and changes in review; ov-1949 has no agent.
///
/// Pure data, with no imports but fixture.ts's: the Node tests read it as it is.

import { boardRead, needsList, otherBoard, otherNeeds, OTHERS, WORKSPACE } from './fixture'

const MINUTE = 60_000
export const BUILDER = 'builder-1'
export const WORKED = 't-1951'
const LINKS = { files: 'Files', changes: 'Changes', loading: 'Loading…' }
const TABS = [{ id: 'activity', label: 'Activity' }, { id: 'terminal', label: 'Terminal' }, { id: 'brief', label: 'Brief' }, { id: 'changes', label: 'Changes' }]

/// Enough to be read half-way on the largest display, each line of its own words: some wrap in one column and not in the other.
const many = (of: string): string[] => Array.from({ length: 60 }, (_, i) => `${of} ${i + 1}: ${'the tab is read from the address, '.repeat(1 + i % 4)}and then kept.`)

/// Each ticket the Board or Needs you names, as its page. `long` gives each more notes, and a longer Brief, than any window shows.
export function ticketPages(now: number, long = false): { id: string; page: object; notes: object[] }[] {
  type Named = { id: string; key: string; title: string }
  const tickets = new Map<string, Named & { workspace: string }>()
  for (const { task, workspace_id: workspace } of [...needsList(now).items, ...otherNeeds(now)] as { task: Named; workspace_id: string }[]) tickets.set(task.id, { ...task, workspace })
  for (const { workspace, summaries } of [boardRead(now), ...OTHERS.map(other => otherBoard(now, other))] as { workspace: string; summaries: Named[] }[]) for (const { id, key, title } of summaries) if (!tickets.has(id)) tickets.set(id, { id, key, title, workspace })
  return [...tickets.values()].map(({ id, key, title, workspace }) => {
    const worked = id === WORKED
    return {
      id,
      page: {
        id, v: 1, key, title, workspace, control: true, seen: now, glyph: worked ? 'run' : 'todo', state: worked ? 'In progress' : 'To do',
        since: { at: now - 38 * MINUTE, ago: worked ? 'started {age} ago' : 'filed {age} ago', now: 'just now' },
        ...(worked ? { live: true, branch: `${key}-keep-tab`, worktree: `wt-${id}`, review: LINKS } : {
          start: { label: 'Start agent', agent: 'Agent', agents: [{ id: 'claude', label: 'Claude Code' }, { id: 'codex', label: 'Codex' }, { id: 'cursor', label: 'Cursor · Not Installed', unavailable: true }] },
        }),
        tabs: worked ? TABS : TABS.slice(0, 3),
        brief: [
          { id: 'intent', title: 'Intent', lines: ['The Board opens on the tab it was left on, so a reload doesn\'t lose your place.'] },
          { id: 'acceptance', title: 'Done when', criteria: [{ text: 'A reload keeps the tab', met: true }, { text: 'A link to a tab still wins', met: false }] },
          { id: 'constraints', title: 'Constraints', lines: ['The tab is the address\'s, not a cookie\'s', 'No new words', ...(long ? many('Line') : [])] },
          { id: 'waiting', title: 'Waiting on', lines: ['Nothing.'], quiet: true },
        ],
      },
      notes: [...(long ? many('Note') : []).map((text, i) => ({ id: `${id}-m${i}`, v: 1, ticket: id, at: now - (300 - i) * MINUTE, text, by: 'Note · progress' })), ...(worked
        ? [{ id: `${id}-n1`, v: 1, ticket: id, at: now - 21 * MINUTE, text: 'Step 2 of 4 done: the tab is read from the address', by: 'Note · progress', done: true }]
        : [{ id: `${id}-n1`, v: 1, ticket: id, at: now - 40 * MINUTE, text: 'Filed from the plan', by: 'Note · orchestrator', quiet: true }])],
    }
  })
}

export function builderAgent(): object {
  return { id: 'a-builder', v: 1, terminal: BUILDER, label: 'Claude · Opus', harness: 'Claude · Opus', glyph: 'ask', rank: 1, ticket: WORKED, workspace: WORKSPACE, doing: 'Asks to run a command', calmDoing: 'Building · step 3 of 4', progress: 0.6 }
}

/// A second one, at work while nothing waits on the owner (runner.ts).
export function reviewerAgent(): object {
  return { id: 'a-reviewer', v: 1, terminal: 'reviewer-1', label: 'Codex · GPT-5', harness: 'Codex · GPT-5', glyph: 'run', rank: 2, ticket: 't-1944', workspace: WORKSPACE, doing: 'Reviewing · step 4 of 4', progress: 0.9 }
}

export function builderThread(now: number): object[] {
  const row = (i: number, ago: number, kind: string, text: string, more: object = {}): object => ({ id: `b${i}`, v: 1, thread: BUILDER, ord: i, kind, text, at: now - ago * MINUTE, ...more })
  const ran = (name: string, result: string) => ({ detail: { name, result } })
  return [
    row(0, 38, 'turn', 'Keep the Board\'s tab across a reload.', { turn: true, working: true }),
    ...Array.from({ length: 24 }, (_, i) => i % 4
      ? row(1 + i, 37 - i, 'tool', `src/client/board/part-${i}.ts`, { icon: 'file-text', verb: 'Read', state: 'ok', ...ran('Read', `export const part${i} = ${i}`) })
      : row(1 + i, 37 - i, 'prose', 'The tab is kept in **component state**, so a reload starts at the first one. The address already names the workspace; `?tab=` can name this too.')),
    row(30, 9, 'tool', 'board.ts, route.ts', { icon: 'pencil', verb: 'Edited', state: 'ok' }),
    row(31, 6, 'tool', 'npm test -- board', { icon: 'square-terminal', verb: 'Ran', state: 'fail', ...ran('Bash', '✓ 41 passed  ✗ 1 failed\n  board › a link to a tab wins over the kept one') }),
    row(32, 2, 'prose', 'One test fails: a link to a tab loses to the kept one. I\'ll read the address first.'),
    row(33, 0, 'tool', 'route.ts', { icon: 'pencil', verb: 'Edited', state: 'run', doing: 'Editing route.ts' }),
  ]
}

/// What the builder's terminal shows as it is attached.
export const SCREEN = '\x1b[32m✓\x1b[0m board › keeps its tab across a reload\r\n\x1b[31m✗\x1b[0m board › a link to a tab wins over the kept one\r\n\r\nTests:  \x1b[31m1 failed\x1b[0m, \x1b[32m41 passed\x1b[0m\r\n\r\n> '

/// `web_review`'s answers, in its own shapes: the changes with a verdict to give, and the worktree's top folder.
export function reviewed(request: { view: string; path?: string; position?: { file?: string }; edit?: { action: string } }): object {
  // A line longer than a phone is wide, which scrolls sideways (ov-2194).
  if (request.view === 'file') return { title: '', path: request.path ?? '', root: 'ov-1951-keep-tab', refresh: 'Refresh', parent: { label: 'Up', path: '' }, entries: [], text: '# Board\n\nThe Board keeps the tab you left it on, across a reload, and a link that names a tab still wins over the kept one.\n' }
  if (request.view !== 'changes') return { title: '', path: request.path ?? '', root: 'ov-1951-keep-tab', refresh: 'Refresh', entries: [{ label: 'src', kind: 'Folder', view: 'directory', path: 'src' }, { label: 'README.md', kind: 'File', view: 'file', path: 'README.md' }] }
  const position = { comparison: 'branch', candidate: 'c1', file: request.position?.file || 'src/client/board/route.ts', from: 0, line: '' }
  const line = (id: string, sign: string, kind: string, text: string, n: number) => ({ id, label: `Line ${n}`, kind, sign, text, noNewline: false, newNumber: n, position: { ...position, line: id }, comments: [] })
  const verdict = request.edit?.action
  return {
    title: '', branch: 'ov-1951-keep-tab', summary: '2 files · +18 −4', empty: 'No changes.', refresh: 'Refresh', marks: {}, position,
    comparisons: [{ label: 'Branch', selected: true, position: { ...position, file: '' } }],
    files: ['src/client/board/route.ts', 'test/board.test.ts'].map(path => ({ path, stats: '+9 −2', position: { ...position, file: path } })),
    diff: { hunks: [{ header: '@@ tabOf @@', lines: [
      line('a', ' ', '', 'export function tabOf(url: URL): string {', 1), line('b', '+', 'added', "  return url.searchParams.get('tab') ?? kept()", 2), line('c', ' ', '', '}', 3),
      line('d', '+', 'added', "export const kept = (): string | null => sessionStorage.getItem('fc.board.tab') ?? localStorage.getItem('fc.board.tab')", 4),
    ] }] },
    ...(verdict ? { said: verdict === 'approve' ? 'Approved.' : 'Changes requested.' } : { verdict: { approve: 'Approve', request: 'Request changes', field: 'What should change', send: 'Send', cancel: 'Cancel' } }),
  }
}
