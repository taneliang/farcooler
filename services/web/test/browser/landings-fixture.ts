/// ov-1751's Landings page as data (landings.html), and 400 older landings behind it: what the core's
/// `glacier_landings` says of each, in its words, for the frame's harness and the budget check.

import type { LandingsWords } from '../../src/client/glacier/app'
import type { Entity, Outcome, Repair } from '@farcooler/glacier-core/protocol/messages'

export const LANDINGS_WORDS: LandingsWords = {
  label: 'Landings', loading: 'Loading landings', emptyTitle: 'No landings', empty: 'Nothing is landing, and nothing has landed yet.', steps: 'Steps',
  retry: 'Retry', retryHint: 'Retry the landing’s failed tickets', menu: 'More actions', looking: 'Checking what can be done',
  nothing: 'Nothing to repair', unread: 'Couldn’t check. Try again', openChanges: 'Open changes', keep: 'Don’t do it', cancel: 'Cancel',
  unconfirmed: 'The action wasn’t confirmed. Check the landing before trying again.',
}

type Row = Entity<'landingRow'>
type Commit = Row['commits'][number]
const min = 60_000
const day = 1440 * min
const NEWEST_FIRST = 9_999_999_999_999

export const commit = (n: number, title: string, sha: string, rounds?: string): Commit => ({ task: `t${n}`, key: `ov-${n}`, title, sha, ...(rounds ? { rounds } : {}) })

const DAYS = ['Today', 'Yesterday', 'Sunday', 'Saturday', 'Friday', 'Thursday', 'Wednesday']
/// A landing on main, `back` days ago at `time`.
function landed(now: number, back: number, time: string, commits: Commit[]): Row {
  const [h, m] = time.split(':').map(Number)
  const midnight = now - (now % day)
  const at = midnight - back * day + (h * 60 + m) * min
  const date = new Date(midnight - back * day)
  const title = DAYS[back] ?? `${date.toUTCString().slice(0, 3)}, ${date.toUTCString().slice(8, 11)} ${date.getUTCDate()}`
  return {
    id: `l-${commits[0].key}`, v: 1, workspace: 'w', group: `day:${date.toISOString().slice(0, 10)}`, groupTitle: title, groupOrder: 1000 + back,
    rank: NEWEST_FIRST - at, glyph: 'done', detail: `Landed · ${commits.map(c => c.key).join(', ')}`, key: commits[0].key, title: commits[0].title,
    ...(commits.length > 1 ? { meta: `${commits.length} tickets` } : commits[0].rounds ? { rounds: commits[0].rounds } : {}), time, since: at, commits,
  }
}

const STEPS = ['Base', 'Rebase', 'Tests', 'Merge', 'CI']
/// The gate's landing, at its `at`th step.
export function gate(now: number, at: number): Row {
  return {
    id: 'l-ov-1744', v: 10 + at, workspace: 'w', group: 'gate', groupTitle: 'In the gate', groupOrder: 0, rank: now - 14 * min, glyph: 'run',
    progress: at / STEPS.length, detail: 'In the gate · ov-1744', key: 'ov-1744', title: 'Gate: one compile serves the binaries and the tests', since: now - 14 * min,
    steps: STEPS.map((title, i) => ({ title, glyph: i < at ? 'done' : i === at ? 'run' : 'todo', now: i === at })),
    commits: [commit(1744, 'Gate: one compile serves the binaries and the tests', '3c1f0a9')], repairs: true,
  }
}

export function landings(now: number): Row[] {
  const waits = (n: number, title: string, extra: Partial<Row>): Row => ({
    id: `l-ov-${n}`, v: 1, workspace: 'w', group: 'waiting', groupTitle: 'Waiting to land', groupOrder: 1, rank: now - 52 * min, glyph: 'ask', detail: `Waiting for you · ov-${n}`,
    key: `ov-${n}`, title, since: now - 52 * min, commits: [commit(n, title, '9b04d1e')], repairs: true, ...extra,
  })
  return [
    gate(now, 2),
    waits(1741, 'Web: Glacier tokens and components', { note: 'after your review', rounds: '3 review rounds' }),
    waits(1736, 'Tests: lock tests never touch the real gate lock', {
      group: 'failed', groupTitle: 'Failed', groupOrder: 2, glyph: 'fail', detail: 'Failed · ov-1736', note: 'rust-tests timed out', retry: true, rounds: '5 review rounds',
    }),
    landed(now, 0, '05:08', [commit(1748, 'Main’s red is a dead-hold test flake from ov-1734, not ov-1745', 'e2b1c07')]),
    landed(now, 0, '03:06', [commit(1731, 'Tests: the hold keeps reaping after its agent exits', '41d9a3f', '1 review round')]),
    landed(now, 0, '03:05', [commit(1737, 'Tests: the many-accounts connect test passes under load', 'b7730c2')]),
    landed(now, 0, '02:50', [commit(1745, 'Landing: retry candidates’ CI like main’s', '0f6e8d4')]),
    landed(now, 1, '23:16', [commit(1746, 'Design: polish the calm UI directions (v2)', '5a12e90')]),
    landed(now, 1, '22:16', [commit(1725, 'Tests: relay tests get 30 s so the gate passes under load', 'c08b7d1')]),
    landed(now, 1, '21:48', [
      commit(1705, 'Tests: keep the Chrome prompt fixture where selection maps it', '770b446'),
      commit(1706, 'Send the trust remedy to a folder that covers the build', '5f2601a', '2 review rounds'),
      commit(1707, 'Name Claude Code’s new first-run prompts', '7871670'),
    ]),
  ]
}

const TITLES = ['Web: the plan reads only what moved', 'Runner: task.list sends a summary form', 'Engine: a landing retries its CI once', 'Gate: the wasm module builds once']
/// `n` landings older than those, eight a day, oldest first as `MemoryRunner.keepHistory` takes them.
export const history = (now: number, n: number): Row[] => Array.from({ length: n }, (_, i) =>
  landed(now, 2 + Math.floor(i / 8), `${String(22 - 2 * (i % 8)).padStart(2, '0')}:14`, [commit(1700 - i, `${TITLES[i % TITLES.length]}, part ${i + 1}`, (0x1a2b3c0 + i).toString(16))])).reverse()

const offer = (kind: string, label: string, confirm: string, extra: Partial<Repair> = {}): Repair =>
  ({ item: 'group-7-a', kind, guard: 'g1', label, confirm, destructive: false, reasonLabel: null, ...extra })
/// What each landing's menu offers, as `landing_repairs` does.
export const REPAIRS: Readonly<Record<string, Repair[]>> = {
  'l-ov-1744': [offer('cancel', 'Cancel Landing', 'The landing stops, and its tickets go back to wait for another.', { destructive: true })],
  'l-ov-1741': [],
  'l-ov-1736': [
    offer('resolve', 'Resolve Step · ov-1736', 'The step’s result is read again from what it left.'),
    offer('close', 'Close Landing', 'The landing is over. Its record stays.', { destructive: true, reasonLabel: 'Why It Is Over' }),
  ],
}
export const RETRIED: Outcome = { ok: true, message: 'Retried ov-1736.', detail: null }
