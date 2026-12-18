/// What the spike's screens show (ov-1945): a runner's Needs you and a Board,
/// as the shared core projects them. The words are `glacier_shell::needs_words`
/// and `glacier_board::words` (crates/client), copied while the native app
/// has no way to call the core: see reports/ov-1945, "The Rust core".
/// Pure data, so the DOM components and the native screen draw the same items.

import type { Entity } from '../../web/src/client/glacier/protocol/messages'
import type { NeedsWords } from '../../web/src/client/glacier/select/needs'

export const NEEDS_WORDS: NeedsWords = {
  title: 'Needs you', label: 'Waiting on you', empty: 'Nothing is waiting on you.',
  opening: 'Reading what is waiting…', reply: 'Reply…', replyLabel: 'Your reply',
  send: 'Send', cancel: 'Cancel', openTicket: 'Open the ticket (Enter)', onGitHub: 'View on GitHub',
  answering: 'Sending…', refused: 'That answer didn’t reach the runner. The item is back.',
  gone: 'The item you had open is no longer waiting. Choose another to open it.',
  keys: 'J / K move · 1–9 answer · R reply · Enter opens the ticket or pull request',
  ages: { now: 'now', m: '{n}m', h: '{n}h', d: '{n}d' },
  tab: 'Far Cooler', tabCount: '({n}) Far Cooler',
}

export const BOARD_WORDS = { label: 'Tickets', tabs: 'Show', loading: 'Loading tickets', empty: {} }

export const WORKSPACE = 'w'

const MINUTE = 60_000

/// The items, `since` measured back from `now`.
export function needs(now: number): Entity<'need'>[] {
  const item = (n: number, more: Partial<Entity<'need'>> & Pick<Entity<'need'>, 'id' | 'key' | 'title' | 'body'>): Entity<'need'> => ({
    v: 1, runner: '', group: 'yours', groupTitle: 'Yours', groupOrder: 0, rank: n, about: 'Decision on',
    since: now - (n + 1) * 7 * MINUTE, counted: true, glyph: 'ask', answers: [], text: more.title, workspace: WORKSPACE, ...more,
  })
  return [
    item(0, {
      id: 'n-permission', key: 'ov-1951', title: 'Allow `cargo test -p farcooler-client`?', about: 'Permission for',
      ticket: 'ov-1951', task: 't-1951', ticketTitle: 'Board: keep the tab across a reload', terminal: 'builder-1',
      body: 'The builder wants to run the client crate\'s tests.\n\nThe command reads and writes only its own target directory.',
      answers: [
        { id: 'yes', title: 'Allow', primary: true, press: { how: 'ask', terminal: 'builder-1', ask: 'a1', option: 'yes' } },
        { id: 'no', title: 'Deny', destructive: true, press: { how: 'ask', terminal: 'builder-1', ask: 'a1', option: 'no' } },
      ],
    }),
    item(1, {
      id: 'n-decision', key: 'ov-1949', title: 'Keep the old Plan screen for one more release?',
      ticket: 'ov-1949', task: 't-1949', ticketTitle: 'Plan: move to Glacier',
      body: 'The new Plan draws every section the old one did except the archive.\n\nKeeping the old screen costs one more route; dropping it now loses the archive until ov-1950 lands.',
      answers: [
        { id: 'keep', title: 'Keep it', primary: true, press: { how: 'decide', task: 't-1949', body: 'Keep it' } },
        { id: 'drop', title: 'Drop it now', press: { how: 'decide', task: 't-1949', body: 'Drop it now' } },
      ],
      reply: { task: 't-1949' },
    }),
    item(2, {
      id: 'n-review', key: 'ov-1944', title: 'Review: a passkey\'s refusals live in the page\'s store', about: 'Review of', meta: '+212 −40',
      ticket: 'ov-1944', task: 't-1944', ticketTitle: 'Passkey refusals', glyph: 'todo',
      body: 'Four files change. The landing gate is green.',
      answers: [{ id: 'changes', title: 'See the changes', primary: true, press: { how: 'changes', task: 't-1944' } }],
    }),
    item(3, {
      id: 'n-other', key: 'ov-1940', title: 'Which relay region should the EU runners use?', group: 'others', groupTitle: 'Everyone else', groupOrder: 1,
      ticket: 'ov-1940', task: 't-1940', ticketTitle: 'Relay regions',
      body: 'Frankfurt is 9 ms closer for both EU runners; Amsterdam is where the TURN server already runs.',
      answers: [
        { id: 'fra', title: 'Frankfurt', primary: true, press: { how: 'decide', task: 't-1940', body: 'Frankfurt' } },
        { id: 'ams', title: 'Amsterdam', press: { how: 'decide', task: 't-1940', body: 'Amsterdam' } },
      ],
      reply: { task: 't-1940' },
    }),
    ...Array.from({ length: 24 }, (_, i) => item(4 + i, {
      id: `n-bulk-${i}`, key: `ov-${1900 - i}`, title: `Approve the draft for ticket ${1900 - i}`, group: 'others', groupTitle: 'Everyone else', groupOrder: 1,
      ticket: `ov-${1900 - i}`, task: `t-${1900 - i}`, about: 'Draft of',
      body: 'The orchestrator drafted this ticket from the plan. Approve to put it in To Do.',
      answers: [{ id: 'approve', title: 'Approve', primary: true, press: { how: 'decide', task: `t-${1900 - i}`, body: 'Approve' } }],
    })),
  ]
}

const GROUPS: Entity<'group'>[] = [
  { id: 'g-needs', v: 1, title: 'Needs you', tab: 'now', tabTitle: 'Now', order: 0 },
  { id: 'g-progress', v: 1, title: 'In progress', tab: 'now', tabTitle: 'Now', order: 1 },
  { id: 'g-next', v: 1, title: 'Up next', tab: 'now', tabTitle: 'Now', order: 2 },
  { id: 'g-landed', v: 1, title: 'Landed today', tab: 'now', tabTitle: 'Now', order: 3 },
  { id: 'g-backlog', v: 1, title: 'Backlog', tab: 'backlog', tabTitle: 'Backlog', order: 4 },
]

export function board(now: number): { group: Entity<'group'>[]; ticket: Entity<'ticket'>[] } {
  const titles = [
    'Native app: the session key in the Keystore', 'Board: keep the tab across a reload', 'Plan: move to Glacier',
    'Passkey refusals', 'Relay regions', 'Landings: show the gate\'s repairs', 'Thread: page older rows by 100',
    'Search: rank exact keys first', 'Pane: remember docked or folded', 'Composer: keep pasted files on a reload',
  ]
  const glyphs = { 'g-needs': 'ask', 'g-progress': 'run', 'g-next': 'todo', 'g-landed': 'done', 'g-backlog': 'todo' } as const
  const ticket: Entity<'ticket'>[] = []
  for (let i = 0; i < 60; i++) {
    const group = GROUPS[i < 4 ? 0 : i < 14 ? 1 : i < 30 ? 2 : i < 40 ? 3 : 4].id as keyof typeof glyphs
    ticket.push({
      id: `t-${1960 - i}`, v: 1, key: `ov-${1960 - i}`, title: titles[i % titles.length], group, rank: i,
      since: now - (i + 1) * 47 * MINUTE, workspace: WORKSPACE, glyph: glyphs[group],
    })
  }
  return { group: GROUPS, ticket }
}
