/// ov-1751's Plan (plan.html) as the core projects it (`glacier_plan`): the
/// tickets, the steps, the initiatives and the rulings the drawing has. The
/// words here stand in for the core's, whose own are tested in
/// crates/client/src/glacier_plan/tests.rs.

import type { PlanWords } from '../../src/client/glacier/app'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'

type Row = Entity<'planRow'>
type Section = Entity<'planSection'>

export const PLAN_WORDS: PlanWords = {
  label: 'Plan', loading: 'Loading the plan', oldTitle: 'Update needed', reorder: 'Reorder', reorderHint: 'Reorder the line', done: 'Done', inStep: '{age} in this step',
  moveUp: 'Move {what} up', moveDown: 'Move {what} down', moveKeys: 'Alt+Up and Alt+Down', moveWhat: 'The order',
  keep: 'Keep', keepHint: 'Keep this decision', keepAll: 'Keep all', more: 'Show more',
  next: 'Next', nextHint: 'What happens next', save: 'Save', cancel: 'Cancel', edit: 'Edit what’s next',
  keptWhat: 'The decision', keptAllWhat: 'The decisions', nextWhat: 'The Next line',
}

const min = 60_000
const row = (section: string, rank: number, key: string, title: string, sub: string, extra: Partial<Row>): Row =>
  ({ id: `p-${key}`, v: 1, workspace: 'w', section: `w:${section}`, rank, key, title, sub, ...extra })
const ticket = (section: string, rank: number, key: string, title: string, sub: string, extra: Partial<Row>): Row =>
  row(section, rank, key, title, sub, { task: `t-${key}`, ...extra })
const section = (id: string, order: number, title: string, note: string, extra: Partial<Section> = {}): Section =>
  ({ id: `w:${id}`, v: 1, workspace: 'w', order, title, note, ...extra })

export const planSections = (): Section[] => [
  section('running', 0, 'Running now', '3 of 4 agent slots', { reorder: true }),
  section('next', 1, 'Next, in order', '5'),
  section('initiatives', 2, 'Initiatives', '2'),
  section('rulings', 3, 'Decided for you', '2', { keepAll: true }),
]

export const planRows = (now: number): Row[] => linked([
  ticket('running', 0, 'ov-1744', 'Gate: one compile serves the binaries and the tests', 'Lander · in the gate, CI', { glyph: 'run', progress: 0.6, since: now - 22 * min, stepSince: now - 14 * min }),
  ticket('running', 1, 'ov-1743', 'Web: the orchestrator pane, its questions and landings', 'Builder · step 3 of 8, drawing the question card', { glyph: 'run', progress: 0.38, since: now - 38 * min }),
  ticket('running', 2, 'ov-1751', 'Design: the layout of the key screens and the orchestrator', 'Step 6 of 8, the critique pass', { glyph: 'run', progress: 0.75, since: now - 75 * min }),
  ticket('next', 0, 'ov-1747', 'Tests: the dead-hold test stops flaking on a loaded host', 'Waits on you: run the test 50 times?', { glyph: 'ask' }),
  ticket('next', 1, 'ov-1741', 'Web: Glacier tokens and components', 'Waits on your review', { glyph: 'ask' }),
  ticket('next', 2, 'ov-1742', 'Web: the Glacier shell, sidebar and keyboard map', 'Starts when ov-1741 lands', { glyph: 'todo' }),
  ticket('next', 3, 'ov-1738', 'Engine: give the long-board test the gate’s ten minutes', 'Starts when a slot frees', { glyph: 'todo' }),
  ticket('next', 4, 'ov-1739', 'Web: a long typed message arrives as typed, not as a paste', 'Starts when a slot frees', { glyph: 'todo' }),
  initiative(0, 'calm', 'Calm UI', 'ov-1742, the shell', '4 of 9'),
  { ...initiative(1, 'gate', 'The gate under load', 'ov-1738', '7 of 10'), sub: 'Waiting on you: ov-1747’s test run', stale: 'Stale: the Next line names closed ov-1980 and ov-2011' },
  ruling(0, 'ov-1748', 'Not reverting ov-1745: the flake is ov-1734’s test', 'Main’s red came from a test that read the hold too early.', 'Revert ov-1745 by hand.', now - 240 * min),
  ruling(1, 'ov-1746', 'Lucide for icons: ISC, not tied to a product', 'It covers every icon the drawings use.', 'Swap the sprite; the names are ours.', now - 600 * min),
])

/// The rows with where a step up or down is, as the core says it: a ticket that is next goes by another of its rank
/// (the ones that ask, then the rest), and an initiative takes a place.
export function linked(rows: Row[]): Row[] {
  const rank = (row: Row): string | null => row.section === 'w:next' ? `next ${row.glyph === 'ask'}` : row.section === 'w:initiatives' ? 'initiatives' : null
  const sorted = [...rows].sort((a, b) => a.section.localeCompare(b.section) || a.rank - b.rank)
  const near = (row: Row, by: number): string | undefined => {
    const other = sorted[sorted.indexOf(row) + by]
    if (!rank(row) || !other || rank(other) !== rank(row)) return undefined
    return row.task ? other.task : String(other.rank + 1)
  }
  return rows.map(row => ({ ...row, up: near(row, -1), down: near(row, 1) }))
}

function initiative(rank: number, id: string, title: string, next: string, meta: string): Row {
  return { id: `i-${id}`, v: 1, workspace: 'w', section: 'w:initiatives', rank, title, sub: `Next: ${next}`, icon: 'route', meta, detail: `${title}, its outcome`, edit: next }
}

function ruling(rank: number, key: string, title: string, why: string, reversal: string, since: number): Row {
  return row('rulings', rank, key, title, why, { icon: 'check', since, more: `To reverse it: ${reversal}`, keep: true })
}

/// `?plan=long`: 400 tickets in Next, 50 of them sent and the rest behind Show more, oldest place last.
export const longNext = (from: number, to: number): Row[] => Array.from({ length: to - from }, (_, i) =>
  ticket('next', from + i, `ov-${3000 + from + i}`, `Ticket ${from + i + 1} in the line`, 'Starts when a slot frees', { glyph: 'todo' }))
export const nextSection = (total: number, more: boolean, v = 2): Section => ({ ...section('next', 1, 'Next, in order', String(total), { more }), v })

/// `?plan=none`: an empty board, as a browser that may only read sees it.
export const emptySections = (): Section[] => [
  section('running', 0, 'Running now', '0 of 4 agent slots', { empty: 'Nothing is running.' }),
  section('next', 1, 'Next, in order', '', { empty: 'Nothing is queued. Move a ticket to To Do to put it in line.' }),
]
/// `?plan=old`: a runner without `plan.sections`.
export const oldSections = (): Section[] => [section('old', 0, '', '', { empty: 'This runner is too old to show the plan here. Update Far Cooler on it.' })]
