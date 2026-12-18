/// The fleet: what a runner's rows say, who is quiet, how much is waiting, and the
/// state a card shows for it.
///
/// Split out of `index.ts` by route group (ov-1995).

import { cut, quietAfterMs, ROW_RETENTION_MS, WORKSPACE_BUDGET } from './bounds'
import { type PlanLead } from './plan-glance'
import { totalOf, type Machine } from './needs-total'
import { type ActivityRow, type ActivityState, type CardAsk } from './push'
import type { Env, Notification } from './index'

/// The `update_token` of a card the relay started while the app was not running.
///
/// A row HAS to exist the moment a card is push-started, or the next push finds
/// none and starts another card. The daemon sends `working` about every ten
/// seconds for the length of a run, so a half-hour run would leave on the order
/// of a hundred and eighty cards on the lock screen — none of which the relay
/// holds an update token for, and none of which it can therefore ever end. This
/// row is what `UNIQUE (account_id)` refuses the second start against, which is
/// the invariant the comment on that constraint already claims.
///
/// The empty string rather than NULL because `install_cards.update_token` is
/// declared NOT NULL, the migrations in this service are additive only — see the
/// header of 0006 for why — and SQLite cannot loosen a column in place.
///
/// It is NOT a token and must never reach APNs: an activity push addressed to
/// the empty string addresses no activity. Every read of `update_token` has to
/// ask whether it is this first, and the one place that writes a real one,
/// `/v1/devices/activity`, already 400s an empty `updateToken` — so the app
/// cannot report this value by accident.
export const TOKEN_UNKNOWN = ''

/// How long an unaddressable row may hold this install's one card slot.
///
/// **One bound where there were two, because they had become the same bound.**
/// `DISMISSAL_MEMORY_MS` stood beside this and held a swipe in memory for an
/// hour so a dismissed card could not come back within ten seconds. That job is
/// done differently now: a swipe is answered by a `blocked` push and by nothing
/// else, because `working` no longer starts cards at all, and the escalation
/// below clears the dismissal as it raises the replacement. What was left of the
/// old constant was "forget a refusal that has aged out and free the slot" —
/// which is this, read off the same `updated_at` that a dismissal stamps. Two
/// constants of the same value, doing overlapping jobs, is exactly the drift a
/// number is supposed to avoid.
///
/// What this covers, then, is every way a row can outlive the card it stands
/// for:
///
///   - **a start APNs accepted that the phone never rendered.** `startCard`
///     writes its row only after an accepted push now, which closes the case of
///     a REFUSED start holding the slot; acceptance is not rendering, and an app
///     that is never opened never files the update token that would make the
///     card addressable. A row stuck that way used to refuse the install a card
///     for the rest of time, silently — and `updated_at`, written in four places
///     and read in none, was sitting right there answering nobody. This is the
///     read it was missing.
///   - **a swipe on a fleet that never blocks again.** The person refused the
///     card, nothing has asked them a question since, and the row is holding a
///     slot for a card that is gone.
///
/// An hour, which is `STALE_AFTER_S` in `services/relay/src/push.ts` and the
/// same number for the same reason: after that long the relay does not know
/// whether the card it believes in is on any lock screen, and a card marked
/// stale that nothing can move is worth less than the chance to start a fresh
/// one.
export const CLAIM_MEMORY_MS = 60 * 60 * 1000

/// How long a WORKING row keeps a LINE on the card before it collapses into
/// `+N more`. Blocked and done rows keep theirs at any age: see `speaks`.
///
/// Deliberately `STALE_AFTER_S` again: a row goes quiet exactly when the card as
/// a whole would be marked out of date, so there is one number to reason about
/// rather than two that drift apart. A quiet row is still in the fleet — still
/// counted in the totals — it just stops spending one of the few lines the card
/// has on a claim about now that nothing has vouched for in an hour.
const ROW_QUIET_AFTER_MS = 60 * 60 * 1000

/// How many agents the card draws a line for.
///
/// **Four, and the ceiling it is measured against is not four.** The binding
/// limit here is the card's height, not the payload: a Live Activity's lock
/// screen presentation is a few lines tall, and the design answers that with
/// `+N more` rather than by growing.
///
/// The byte arithmetic, because "measured" has to mean measured. A row encodes
/// to 341 bytes of JSON typically and 399 at its worst — a 36-character UUID, a
/// 24-character label and runner name, a 40-character detail line, three counts
/// and 88 characters of base64 trace. The card's fixed part — headline, header
/// counts, totals, the `aps` envelope and an alert — is 689 bytes at its worst.
/// So `(4096 - 689) / 399` is **8 rows** against the APNs payload cap, and
/// ActivityKit's separate 4KB cap on the content state alone allows 9. Eight is
/// the real maximum and four is a design choice inside it, which is the opposite
/// of the manifest ceiling that was written as fifteen and measured at four.
///
/// The trace's anchor (migration 0009) adds `,"traceAnchor":5960000` — 22
/// bytes, because `traceAnchor()` refuses anything newer than the current
/// five-minute bucket and that index is seven digits until 2065 — making the
/// worst row 421, and `(4096 - 689) / 421` is still 8.
///
/// The workspace (migration 0011) adds `,"workspace":"…"` at up to
/// `WORKSPACE_BUDGET` bytes — 63 in all — to each row and to the headline, and
/// the header's `,"needsYou":4294967295` is 22 more on the fixed part. That is
/// a worst row of 484 over a fixed part of 774, and `(4096 - 774) / 484` is 6.
///
/// `STATE_BUDGET` is what enforces the measurement rather than trusting it.
const ROWS_SHOWN = 4

/// The most an encoded content state may reach, in bytes.
///
/// ActivityKit caps a content state at 4KB and APNs caps the whole payload the
/// same way, and neither truncates: a card over the line is REFUSED, which looks
/// from every side like a relay that sent nothing. The arithmetic above says
/// four rows cannot reach this — but the arithmetic assumes bounded fields, and
/// every bound in it belongs to a runner that ships separately from this worker.
/// So rows are added until one would cross this line and then no more, which
/// costs a fleet card its last row in the worst case and never costs it the card.
///
/// Three kilobytes rather than four: the state is the largest part of the
/// payload and not all of it, and the headroom is the envelope, the alert and the
/// attributes a start also carries.
///
/// Exported because that last sentence is arithmetic and nothing was checking
/// it. `STATE_BUDGET` bounds the state; the cap APNs applies is on the whole
/// payload, and a budget raised to fill the cap on its own would put every
/// alerting push over it — silently, since a refused push is indistinguishable
/// from a relay that sent nothing. See `leaves room in the payload for the alert
/// and the envelope` in `test/relay.test.ts`, which measures the envelope off a
/// real start and adds it up.
export const STATE_BUDGET = 3 * 1024

/// The most an activity push's alert may spend of that headroom.
///
/// **The alert was unbounded and it is on the same 4KB payload.** Nothing here
/// ever measured it: `title` and `subtitle` are composed on the runner and cut
/// there — `feed::WIDTH` is forty characters and `SAID_WIDTH` a hundred and
/// twenty — so the arithmetic worked out for every real notice and the cap was
/// never the relay's problem. But every one of those bounds belongs to a
/// program that ships separately from this worker, and the failure if one moves
/// is not a long banner: APNs refuses the whole push, and a refused activity
/// push looks from every side like a relay that sent nothing.
///
/// The numbers are generous against what a lock screen can draw and mean against
/// what would break the cap. A banner shows a title on one line and a body on
/// about two, so 128 and 512 bytes are past the point where iOS is already
/// eliding — a cut here can only remove text the person was never shown.
///
/// Exported for the same reason `STATE_BUDGET` is: these are the other half of
/// the payload arithmetic, and the sum of the two halves is what has to fit.
export const ALERT_TITLE_BUDGET = 128
export const ALERT_BODY_BUDGET = 512

/// The shortest interval between two pushes that are only about volume.
///
/// A fleet card changes whenever ANY agent changes, which is strictly more
/// updates than a card about one agent was. Four busy agents pushing every ten
/// seconds is the exact case the old `leads` was protecting against — it did so
/// by refusing three of them the card entirely, which is also why one wedged
/// agent could silence a whole fleet. That protection does not disappear now
/// that rows exist; it moves here, where being wrong costs a number that is ten
/// seconds out of date rather than an agent nobody hears about.
///
/// A status change is news and goes at once: `blocked` and `done` are never
/// held. `+142 −37` becoming `+147 −37` waits.
export const COALESCE_MS = 10 * 1000

/// One agent's row, as the relay stores it. See migrations 0008 and 0011.
export interface AgentRow {
  terminal: string
  label: string | null
  machine: string | null
  /// The `daemons.id` that last wrote this row, or NULL for a row written
  /// before migration 0012. See `composeFleet`.
  daemon_id: string | null
  workspace: string | null
  status: string | null
  detail: string | null
  insertions: number | null
  deletions: number | null
  commits: number | null
  trace: string | null
  trace_anchor: number | null
  started_at: number | null
  status_since: number | null
  updated_at: number
  /// The row's open hook ask, all three or none; only ever on a blocked row.
  /// See migration 0014.
  ask_id: string | null
  ask_tool: string | null
  ask_until: number | null
  /// How the last turn ended: 1 failed, 0 finished, NULL unknown or not
  /// `done`. See migration 0018 and `failedOf`.
  failed: number | null
}

/// How a row's turn ended, as the card carries it: true or false on a `done`
/// row whose runner said, and undefined otherwise — which the app reads as "not
/// told" and answers from its own snapshot.
///
/// Gated on `done` here as well as where the column is written, so a row that
/// has gone back to work never carries an old failure.
function failedOf(row: AgentRow | undefined): boolean | undefined {
  if (!row || row.status !== 'done' || row.failed === null) return undefined
  return row.failed === 1
}

/// Which tier a row sorts into. Lower is more urgent.
///
/// The same precedence the rest of the product uses: an agent waiting on a
/// person outranks one waiting to be read, which outranks one that needs
/// nobody. A status this relay does not recognize sorts last rather than being
/// refused — the daemon ships separately and will eventually send one invented
/// after this code was written, and a card that dropped that agent would be
/// worse than one that draws it at the bottom.
function tier(status: string | null): number {
  if (status === 'blocked') return 0
  if (status === 'done') return 1
  if (status === 'working') return 2
  return 3
}

/// Whether a row still has anything to say about now.
///
/// Only rows in a tier the card draws, and of those, a WORKING row only while
/// it has spoken inside `ROW_QUIET_AFTER_MS`. It is the test the LINES use, and
/// the test the `working` count uses: working is a claim about now, so a quiet
/// working row leaves "in flight" with its line, and `more` owns up to it.
///
/// **Blocked and done are latched, line and all** (ov-166). An agent that
/// stopped for you two hours ago is still stopped for you: it stays in its
/// count at any age, and it keeps its line too. This used to drop any row quiet
/// for an hour, so a card could lead with "1 needs you" over lines that were
/// all working agents, while the app's widget (`FleetSnapshot.isLatched`)
/// listed that agent first. `test/fixtures/fleet-composition.json` holds the
/// two to one answer.
///
/// **And a working row whose runner stopped beating** (ov-71) says nothing about
/// now either, well before its hour is up: the runner promised a beat and
/// missed two. See `quietOf`.
function speaks(row: AgentRow, now: number, quiet: Quiet = NOBODY_QUIET): boolean {
  if (row.status === 'blocked' || row.status === 'done') return true
  if (row.status !== 'working') return false
  if (row.daemon_id !== null && quiet.daemons.has(row.daemon_id)) return false
  return now - row.updated_at < ROW_QUIET_AFTER_MS
}

/// What the card says about an account, derived on every push and stored
/// nowhere.
///
/// **Derived and not stored**, which is the same argument that deleted the
/// `line` field from `ContentState`: a stored header is a second copy of a
/// number the rows already answer, and two writers that can disagree about one
/// fact will. It is a sum over rows the relay just read, every time.
export interface Fleet {
  /// Every row the relay holds for the account, ordered as the card draws them.
  all: AgentRow[]
  /// The ones that get a line. See `ROWS_SHOWN` and `STATE_BUDGET`.
  shown: AgentRow[]
  blocked: number
  /// The worktrees waiting on review, as each runner counted them (ov-181),
  /// plus the `done` rows of a runner that did not send a count, and the
  /// failed turns of every runner. The app's `reviewsWaiting` counts the first;
  /// the card counted only the last two, and the two disagreed.
  ///
  /// A failed turn is added on top of a counting runner's worktrees because
  /// `failed` is a subset of this number: the card says "N failed" and then
  /// `review - failed` "to review", and a worktree count that already left the
  /// failed agent out would have it taken out twice. See `failed`.
  review: number
  /// The `done` rows whose turn failed: a subset of `review`, not a fourth tier,
  /// so an app too old to know this count still counts them somewhere.
  failed: number
  working: number
  /// Each machine's needs-you count where it sent a fresh one, plus the blocked
  /// rows of the machines that did not; NULL when none did. It counts items,
  /// and a decision is an item with no row. See `composeFleet`.
  needsYou: number | null
  insertions: number | null
  deletions: number | null
  commits: number | null
  /// The runners on the card that stopped beating, by name. See `quietOf`.
  quiet: string[]
}

/// Forget this account's rows that have nothing left to say, then read the rest.
///
/// Purging and reading in one place because they are one thought: a row past
/// `ROW_RETENTION_MS` must not reach a card, and the cheapest way to guarantee
/// that is for the only reader to have deleted it first. Per ACCOUNT, on that
/// account's own notice, which is what makes a lazy purge proportional — a
/// person with no runners running costs nothing to keep.
///
/// **The machines' counts are purged and read here too**, for the same reason
/// and on the same clock. A runner that went down never sends a last "0", so its
/// count is a claim nobody has vouched for since; after `ROW_RETENTION_MS` it is
/// nulled rather than merely skipped, and the sum below is over what is left.
/// The sum is read in this function and nowhere else, so it cannot be read
/// without the purge having run first. A revoked machine's row is deleted by
/// `revokeOwned`, count and all, so it is never here to be summed.
///
/// `live` is a token that is speaking in this very request: its runner is not
/// quiet, whatever its last beat says. See `quietOf`.
///
/// `purge` false reads without the three writes, for the sweep's comparison
/// (review m2): a card whose quiet runners haven't changed costs two reads
/// every five minutes and no writes. A day-old row it reads there only
/// decides whether to push; the push itself goes through `refreshCard`,
/// which purges first.
export async function readFleet(
  env: Env,
  account: string,
  now: number,
  live?: string,
  purge = true,
): Promise<Roster> {
  if (purge) {
    await env.DB.prepare(`DELETE FROM live_activities WHERE account_id = ? AND updated_at < ?`)
      .bind(account, now - ROW_RETENTION_MS)
      .run()
    await env.DB.prepare(
      `UPDATE daemons SET needs_you = NULL, needs_you_at = NULL, reviews = NULL, pr_reviews = NULL
       WHERE account_id = ? AND needs_you_at < ?`,
    )
      .bind(account, now - ROW_RETENTION_MS)
      .run()
    // An ask whose hold has ended is over whether or not the runner said so:
    // the daemon refuses it as `not_held` from then on. Nulled here so it
    // reaches no card, even if the `kind: "ask"` clear was lost.
    await env.DB.prepare(
      `UPDATE live_activities SET ask_id = NULL, ask_tool = NULL, ask_until = NULL
       WHERE account_id = ? AND ask_until < ?`,
    )
      .bind(account, now)
      .run()
  }

  const rows = await env.DB.prepare(
    `SELECT terminal, label, machine, daemon_id, workspace, status, detail, insertions, deletions,
            commits, trace, trace_anchor, started_at, status_since, updated_at,
            ask_id, ask_tool, ask_until, failed
     FROM live_activities WHERE account_id = ?`,
  )
    .bind(account)
    .all<AgentRow>()
  // Every machine on the account, with its count if it has one. All of them
  // and not only the counting ones: a row names the token that wrote it, and
  // attributing it to a runner needs that token's install id whether or not
  // the token has a count.
  const paired = await env.DB.prepare(
    `SELECT id, label, name, install_id, needs_you, needs_you_at, reviews, pr_reviews, last_seen_at, beat_every,
            expires_at
     FROM daemons WHERE account_id = ?`,
  )
    .bind(account)
    .all<Machine>()
  const machines = paired.results ?? []
  const held = rows.results ?? []
  return {
    rows: held,
    counts: countsOf(machines, now),
    quiet: quietOf(machines, held, now, live),
  }
}

/// Which of an account's runners stopped beating, among those with a row.
interface Quiet {
  /// Every token of every quiet runner: a row names the token that wrote it,
  /// and a runner paired twice is one runner.
  daemons: Set<string>
  /// Each quiet runner with a row on the account, once, by the name it beats
  /// with and else its pairing label, sorted.
  names: string[]
}

const NOBODY_QUIET: Quiet = { daemons: new Set(), names: [] }

/// The runners that promised to beat and have missed two beats and the slack.
///
/// The same reading `/v1/pulse` gives the phone: one entry per runner (its
/// install id, else its token), the newest beat among its tokens, a runner
/// that never promised a beat (`beat_every` NULL: too old, or withdrawn) never
/// quiet, and one silent past `ROW_RETENTION_MS` forgotten. `live` is a token
/// speaking in this request, so its runner is heard now.
///
/// Named only when the runner has a row: the card is about agents, and a
/// runner with none on it changes nothing the card claims. A row from before
/// migration 0012 names no token and is never attributed.
export function quietOf(machines: Machine[], rows: AgentRow[], now: number, live?: string): Quiet {
  const newest = new Map<string, Machine>()
  for (const machine of machines) {
    if (machine.beat_every === null || machine.last_seen_at === null) continue
    if (now - machine.last_seen_at >= ROW_RETENTION_MS) continue
    if (machine.expires_at !== null && machine.expires_at <= now) continue
    const runner = runnerOf(machine)
    const held = newest.get(runner)
    if (!held || machine.last_seen_at > held.last_seen_at!) newest.set(runner, machine)
  }
  const speaking = machines.find(machine => machine.id === live)
  const heard = speaking ? runnerOf(speaking) : null

  const quiet = new Set<string>()
  for (const [runner, machine] of newest) {
    if (runner === heard) continue
    if (now - machine.last_seen_at! > quietAfterMs(machine.beat_every!)) quiet.add(runner)
  }
  if (quiet.size === 0) return NOBODY_QUIET

  const daemons = new Set(
    machines.filter(machine => quiet.has(runnerOf(machine))).map(machine => machine.id),
  )
  const runnerOfToken = new Map(machines.map(machine => [machine.id, runnerOf(machine)]))
  const named = new Set<string>()
  for (const row of rows) {
    if (row.daemon_id === null || !daemons.has(row.daemon_id)) continue
    const machine = newest.get(runnerOfToken.get(row.daemon_id)!)!
    named.add(machine.name || machine.label)
  }
  return { daemons, names: [...named].sort() }
}

/// The runner a token belongs to: its install id where it sent one, and the
/// token itself where it did not.
function runnerOf(machine: Machine): string {
  return machine.install_id !== null ? `install:${machine.install_id}` : `daemon:${machine.id}`
}

/// The fresh counts, one per RUNNER, and what they cover.
///
/// Tokens of one install are one runner paired more than once, and only the
/// newest count among them stands: re-pairing replaces, never adds. A token
/// with no install id is its own runner, as every token was before 0013.
///
/// None at all is what tells "nobody said" from "everybody said 0": the first
/// is NULL and the card is exactly the card it was before counts existed; the
/// second is a real 0.
export function countsOf(machines: Machine[], now: number): Counts | null {
  const newest = new Map<string, Machine>()
  for (const machine of machines) {
    if (machine.needs_you === null) continue
    const runner = runnerOf(machine)
    const held = newest.get(runner)
    if (!held || (machine.needs_you_at ?? 0) > (held.needs_you_at ?? 0)) newest.set(runner, machine)
  }
  if (newest.size === 0) return null

  const counting = new Set(newest.keys())
  const runners = new Map(machines.map(machine => [machine.id, runnerOf(machine)]))
  // A row from before 0012 names its runner only by label, and every Mac is
  // "This Mac". So a label covers such a row only when EVERY runner that could
  // have written it is counting: each one under that label that has spoken
  // inside `ROW_RETENTION_MS`, which is as old as a row can be. One runner
  // that is not counting and could be the writer, and the row counts — a
  // blocked agent counted twice for a while beats one hidden.
  const writers = new Map<string, Set<string>>()
  for (const machine of machines) {
    const spoke = machine.needs_you !== null ||
      (machine.last_seen_at !== null && now - machine.last_seen_at < ROW_RETENTION_MS)
    if (!spoke) continue
    const under = writers.get(machine.label) ?? new Set<string>()
    under.add(runnerOf(machine))
    writers.set(machine.label, under)
  }
  const labelled = (who: Set<string>) => {
    const labels = new Set<string>()
    for (const [label, under] of writers) {
      if ([...under].every(runner => who.has(runner))) labels.add(label)
    }
    return labels
  }

  // The runners that also said how many worktrees await review, which is a
  // subset of the counting ones, and what they said. A runner that did not
  // (older than migration 0019, or its inbox was unreadable) is not summed
  // here: `composeFleet` counts its `done` rows instead, the way it counts a
  // non-counting runner's blocked ones.
  const reviewers = [...newest.entries()].filter(([, machine]) => (machine.reviews ?? null) !== null)
  const reviewing = new Set(reviewers.map(([runner]) => runner))

  return {
    total: totalOf([...newest.values()]),
    runners,
    counting,
    labels: labelled(counting),
    reviews: reviewers.reduce((sum, [, machine]) => sum + machine.reviews!, 0),
    reviewing,
    reviewLabels: labelled(reviewing),
  }
}

/// What `readFleet` answers: the account's rows, and its machines' fresh
/// needs-you counts, or NULL when no machine has one.
interface Roster {
  rows: AgentRow[]
  counts: Counts | null
  /// The runners that stopped beating. See `quietOf`.
  quiet: Quiet
}

/// The machines on an account that sent a fresh count, and their sum.
///
/// `counting` and `labels` say which rows those counts already cover: a
/// counting runner has counted its own blocked agents, so its rows must not
/// be counted again. A row names the token that wrote it, and `runners` maps
/// that token to its runner, so a row written under an older pairing of a
/// runner is covered by the newer pairing's count. `labels` is for a row from
/// before migration 0012, which names its runner only by label.
interface Counts {
  total: number
  runners: Map<string, string>
  counting: Set<string>
  labels: Set<string>
  /// Worktrees to review, summed over the runners in `reviewing`; and which
  /// rows those runners already account for, as `counting` and `labels` say
  /// for needs-you (ov-181).
  reviews: number
  reviewing: Set<string>
  reviewLabels: Set<string>
}

/// Write down what one notice said about one agent.
///
/// **The relay keeps this and it did not used to keep anything**, which is a
/// real change to a rule stated at length on `/v1/notify` and is why it is
/// spelled out here as well as in the migration. What is kept is exactly what a
/// row draws — a name, a runner, a tier, one composed line, three counts and a
/// trace — for at most a day, per account, purged by the next notice that
/// arrives. Nothing is logged, no body is written anywhere else, and the totals
/// and the header are derived from these rather than stored beside them.
///
/// `status_since` moves only when the tier actually moves, because it is the
/// ordering key: rows sort longest-waiting first within a tier, and stamping it
/// on every notice would sort by who spoke last instead — which is the opposite
/// rule, and it would let a busy agent take the headline from a blocked one by
/// being chatty.
///
/// Counts COALESCE rather than overwrite. A notice that measured nothing this
/// tick has not un-measured what the last one found; absent means "no new
/// answer", and the row keeps the last real one until the runner has another.
///
/// **The trace's anchor does NOT coalesce on its own.** It is an index in units
/// of the trace's own width, so it is only true of the blob it arrived with. A
/// notice that carries a trace replaces the anchor too — with its own, or with
/// NULL from a runner too old to send one — and a notice with no trace keeps
/// both. Coalescing it separately would, after a runner downgrade, pair a fresh
/// blob with a stale index and place every bucket of that row wrong, with
/// nothing to say so.
export async function rememberAgent(
  env: Env,
  account: string,
  daemonId: string,
  machine: string,
  terminal: string,
  status: string,
  state: ActivityState,
  body: Notification,
  prior: AgentRow | undefined,
  now: number,
): Promise<AgentRow> {
  // Built ONCE and used twice: bound into the statement below, and returned to
  // the caller as the row the card composes from.
  //
  // It was written out twice — here and again at the call site — and the two
  // copies could disagree without anything failing, because the card is composed
  // from the caller's copy and only the NEXT request ever reads the column. A
  // rule like `status_since` moving only on a real tier change would then hold
  // for the card in front of the person and not for the row underneath it, and
  // the drift would show up as a card that reorders itself when nothing changed.
  const mine: AgentRow = {
    terminal,
    label: state.label,
    machine,
    // Whose row this is, for the per-runner count. See migration 0012.
    daemon_id: daemonId,
    // Overwritten, never carried forward: absent is a runner saying this agent
    // is in no workspace. See migration 0011.
    workspace: state.workspace ?? null,
    status,
    detail: state.detail,
    insertions: numeric(body.insertions) ?? prior?.insertions ?? null,
    deletions: numeric(body.deletions) ?? prior?.deletions ?? null,
    commits: numeric(body.commits) ?? prior?.commits ?? null,
    trace: trace(body.trace) ?? prior?.trace ?? null,
    trace_anchor: trace(body.trace) !== null
      ? traceAnchor(body.traceAnchor, now)
      : (prior?.trace_anchor ?? null),
    started_at: state.startedAt ?? null,
    // Only when the tier actually moves. See above.
    status_since: prior && prior.status === status ? (prior.status_since ?? now) : now,
    updated_at: now,
    // Overwritten, never carried forward: a blocked notice with no ask says
    // none is open now, and any other status has none. See migration 0014.
    ...askColumns(status === 'blocked' ? askOf(body.ask) : null),
    // Overwritten, never carried forward: a turn that finished after one that
    // failed has not failed, alerted or not. NULL where it is not a `done` or
    // the runner sent no word. See migration 0018.
    failed: status === 'done' && typeof body.failed === 'boolean' ? (body.failed ? 1 : 0) : null,
  }

  await env.DB.prepare(
    `INSERT INTO live_activities
       (id, account_id, terminal, update_token, environment, updated_at,
        label, machine, daemon_id, workspace, status, detail, insertions, deletions,
        commits, trace, trace_anchor, started_at, status_since, ask_id, ask_tool, ask_until,
        failed)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, terminal)
     DO UPDATE SET updated_at = excluded.updated_at,
                   label = excluded.label,
                   machine = excluded.machine,
                   daemon_id = excluded.daemon_id,
                   workspace = excluded.workspace,
                   status = excluded.status,
                   detail = excluded.detail,
                   insertions = COALESCE(excluded.insertions, live_activities.insertions),
                   deletions = COALESCE(excluded.deletions, live_activities.deletions),
                   commits = COALESCE(excluded.commits, live_activities.commits),
                   trace = COALESCE(excluded.trace, live_activities.trace),
                   trace_anchor = CASE WHEN excluded.trace IS NULL
                                       THEN live_activities.trace_anchor
                                       ELSE excluded.trace_anchor END,
                   started_at = excluded.started_at,
                   status_since = excluded.status_since,
                   ask_id = excluded.ask_id,
                   ask_tool = excluded.ask_tool,
                   ask_until = excluded.ask_until,
                   failed = excluded.failed`,
  )
    .bind(
      crypto.randomUUID(),
      account,
      terminal,
      // Not an address and never one. A roster row is about an agent; the one
      // card's address lives on `install_cards`. The column is NOT NULL from
      // 0003 and SQLite cannot loosen one in place, so the sentinel that already
      // means "not an address" is what an additive migration has. See
      // `TOKEN_UNKNOWN` and the header of 0008.
      TOKEN_UNKNOWN,
      mine.updated_at,
      mine.label,
      mine.machine,
      mine.daemon_id,
      mine.workspace,
      mine.status,
      mine.detail,
      // The count this notice measured, not the one carried forward: `COALESCE`
      // above is what carries it, and binding the carried value would make the
      // statement's own rule unobservable.
      numeric(body.insertions),
      numeric(body.deletions),
      numeric(body.commits),
      trace(body.trace),
      // Bound as sent. The `CASE` above is what ignores it when this notice
      // carried no trace, since the blob it would sit beside is the old one.
      traceAnchor(body.traceAnchor, now),
      mine.started_at,
      mine.status_since,
      mine.ask_id,
      mine.ask_tool,
      mine.ask_until,
      mine.failed,
    )
    .run()
  return mine
}

/// A hook ask the daemon actually sent, or NULL.
///
/// `id` must be `hook-ask-` and then letters, digits and dashes, 64 bytes at
/// most; `until` a positive integer. Failing either is no ask at all. `tool`
/// is a word from claude's tool vocabulary or it is dropped, keeping the ask:
/// the buttons work without it. Checked rather than trusted because each one
/// lands on a lock screen and in a 4KB payload, and because a malformed field
/// here must never let content — a command line — ride along.
function askOf(value: unknown): CardAsk | null {
  if (typeof value !== 'object' || value === null) return null
  const { id, tool, until } = value as Record<string, unknown>
  if (typeof id !== 'string' || !/^hook-ask-[0-9A-Za-z-]{1,55}$/.test(id)) return null
  if (typeof until !== 'number' || !Number.isSafeInteger(until) || until <= 0) return null
  return typeof tool === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(tool)
    ? { id, tool, until }
    : { id, until }
}

/// An ask as the three columns it is stored in, all NULL for none.
function askColumns(
  ask: CardAsk | null,
): { ask_id: string | null; ask_tool: string | null; ask_until: number | null } {
  return {
    ask_id: ask?.id ?? null,
    ask_tool: ask?.tool ?? null,
    ask_until: ask?.until ?? null,
  }
}

/// The ask a row puts on the card, if it is blocked and its hold is not over.
export function askOnCard(row: AgentRow, now: number): CardAsk | undefined {
  if (row.status !== 'blocked' || row.ask_id === null || row.ask_until === null) return undefined
  if (row.ask_until <= now) return undefined
  return row.ask_tool !== null
    ? { id: row.ask_id, tool: row.ask_tool, until: row.ask_until }
    : { id: row.ask_id, until: row.ask_until }
}

/// Write what a `kind: "ask"` notice says onto its row, and answer the
/// terminal whose ask actually changed, or NULL when none did.
///
/// Only a row that is still blocked, and only one the sender's own runner
/// wrote: the token that sent it, or any token of the same install once it
/// has sent its id. A row from before migration 0012 names no token and is
/// never matched. With no such row nothing is written — the notice is late,
/// or about an agent the card has moved past — and the next blocked notice
/// carries the ask anyway.
export async function rememberAsk(
  env: Env,
  daemon: { id: string; account_id: string },
  install: string | null,
  body: Notification,
): Promise<string | null> {
  const terminal = typeof body.terminal === 'string' ? body.terminal : ''
  if (!terminal) return null
  const ask = askColumns(askOf(body.ask))
  const result = await env.DB.prepare(
    `UPDATE live_activities SET ask_id = ?, ask_tool = ?, ask_until = ?
     WHERE account_id = ? AND terminal = ? AND status = 'blocked'
       AND daemon_id IN (SELECT id FROM daemons WHERE account_id = ?
                         AND (id = ? OR (? IS NOT NULL AND install_id = ?)))
       AND (ask_id IS NOT ? OR ask_tool IS NOT ? OR ask_until IS NOT ?)`,
  )
    .bind(
      ask.ask_id,
      ask.ask_tool,
      ask.ask_until,
      daemon.account_id,
      terminal,
      daemon.account_id,
      daemon.id,
      install,
      install,
      ask.ask_id,
      ask.ask_tool,
      ask.ask_until,
    )
    .run()
  return (result.meta?.changes ?? 0) > 0 ? terminal : null
}

/// A workspace name the daemon actually sent, cut to `WORKSPACE_BUDGET`, or
/// NULL.
///
/// Cut here rather than trusted, for the reason every length in the card's
/// arithmetic is: the name is the runner's and is spent again on every row of
/// a 4KB card. An empty name is no name.
export function workspace(value: unknown): string | null {
  return typeof value === 'string' && value ? cut(value, WORKSPACE_BUDGET) || null : null
}

/// A trace the daemon actually sent, or NULL.
///
/// Opaque and bounded, which is the whole of what this service knows about it: a
/// trace is 88 characters of base64 by construction — thirteen buckets of two
/// channels plus the axis — and the bound is here so a caller cannot make this
/// column, and through it the APNs payload, any size it likes.
export function trace(value: unknown): string | null {
  return typeof value === 'string' && value ? value.slice(0, 128) : null
}

/// How far a runner's clock may disagree with this worker's before its trace
/// anchor is refused, in seconds.
///
/// **Ten minutes.** An anchor is `now.div_euclid(width)` on the RUNNER's
/// clock, so it is also a claim about what time it is there, and the card puts
/// every row on the grid the newest anchor sets. Ten minutes is far more than
/// an NTP-disciplined clock drifts plus a notice's time in flight, so a healthy
/// runner is never refused, and it is two five-minute columns.
///
/// **This worker's bound is only tight at five minutes** — see `traceAnchor`.
/// The per-width guard is the card's: `AgentKit.ActivityTrace.trusted`
/// applies the same number against the relay's own `updatedAt`, at the width
/// it can read, and refuses a thirty-minute or two-hour anchor that claims a
/// time past it.
export const TRACE_ANCHOR_SLACK_S = 10 * 60

/// A trace anchor the daemon actually sent, and could have sent at `now`, or
/// NULL.
///
/// A whole number and nothing else. `Number.isSafeInteger` keeps a float or a
/// string out of a column the card reads as an integer.
///
/// **Bounded by this worker's clock without decoding the blob, and loosely.**
/// The index is in units of the trace's own width, which is in byte 0 of the
/// base64 and stays there unread — so the only bound that holds at EVERY
/// width is: no fresher than the newest five-minute bucket and no staler than
/// the oldest two-hour one, each widened by `TRACE_ANCHOR_SLACK_S`.
///
/// What that buys, and what it does not:
///
/// - A **five-minute** anchor more than the slack ahead of this worker is
///   refused. That is the only width where the upper edge is tight.
/// - A **thirty-minute** anchor is accepted up to about six times now, and a
///   **two-hour** one up to about twenty-four — a runner a day fast on either
///   width is stored. The card's `ActivityTrace.trusted`, which reads the width,
///   is what refuses those; it is the real per-width time guard.
/// - Every anchor's magnitude is capped: nothing negative, nothing absurd like
///   2^52, and nothing past seven digits until 2065, which is what the payload
///   arithmetic on `ROWS_SHOWN` prices.
///
/// Applied on arrival only. A stored anchor rides with its stored trace and
/// legitimately ages; it is not re-checked against a later `now`.
///
/// `now` is a parameter, in Unix milliseconds, rather than read here: the
/// caller passes the one it stamps the row with, and a test passes a fixed one
/// so the edges of the bound are checked exactly rather than across whatever
/// bucket boundary the wall clock happens to be near. Exported for that test.
export function traceAnchor(value: unknown, now: number): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null
  const seconds = Math.floor(now / 1000)
  const oldest = Math.floor((seconds - TRACE_ANCHOR_SLACK_S) / 7200)
  const newest = Math.floor((seconds + TRACE_ANCHOR_SLACK_S) / 300)
  return value >= oldest && value <= newest ? value : null
}

/// A count the daemon actually sent, or NULL.
///
/// The one place absent-is-not-zero is enforced, and it is a function rather
/// than an inline check because getting it wrong is invisible: `Number(undefined)`
/// is NaN, `undefined || 0` is 0, and either would write a confident zero into a
/// column whose whole purpose is to tell "nobody measured this" from "nothing
/// changed". A card drawing `+0 −0` over a worktree nobody probed is stating a
/// measurement that was never made.
///
/// Type-checked rather than trusted for the same reason `version` and
/// `startedAt` are: the body is whatever a machine posted.
export function numeric(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.floor(value), 0xffffffff)
    : null
}

/// Order the rows, count the tiers, and total what they changed.
///
/// Ordering is `tier` then longest-waiting, in whole seconds (see `waited`), so
/// the agent that needs a person never falls off the bottom and a chatty one
/// cannot climb past a stuck one.
/// Ties break on terminal, because `all()` does not promise an order and a card
/// whose rows shuffled between two identical pushes would be a card that
/// flickers for no reason.
///
/// The counts are over EVERY row (working: every row that still speaks — see
/// below) and the lines are over the first few, which is
/// the whole point of `+N more`: a header that counted only what fits would say
/// "2 need you" while three agents were waiting.
///
/// **`needsYou` is per runner.** Each runner that sent a count contributes that
/// count; each that did not — a runner older than the rollup — contributes its
/// blocked rows, which are the only word on what it has waiting. Runners
/// upgrade one at a time, so a fleet with one of each is the normal state
/// during a rollout, and letting one runner's count stand for the account would
/// hide every other runner's blocked agents. With no count at all it is NULL,
/// and the card falls back to `blocked` exactly as before.
///
/// **Held to the runner by a table.** `test/fixtures/fleet-composition.json`
/// gives fleets and what each side must make of them; the daemon's `rank` is
/// tested against the same file, and so were the deleted phone widgets
/// (ov-1547), whose installed copies still count the same way. Exported,
/// with `countsOf` and `quietOf`, for that test.
export function composeFleet(
  rows: AgentRow[],
  counts: Counts | null,
  now: number,
  quiet: Quiet = NOBODY_QUIET,
): Fleet {
  const all = [...rows].sort((a, b) => {
    const byTier = tier(a.status) - tier(b.status)
    if (byTier !== 0) return byTier
    const byWait = waited(b, now) - waited(a, now)
    if (byWait !== 0) return byWait
    return a.terminal < b.terminal ? -1 : a.terminal > b.terminal ? 1 : 0
  })

  let insertions: number | null = null
  let deletions: number | null = null
  let commits: number | null = null
  // Absent stays absent all the way up. A fleet where nobody has measured
  // anything reports no totals rather than `+0 −0`, and one where a single row
  // has numbers reports that row's — which is the honest sum of what is known.
  for (const row of all) {
    if (row.insertions !== null) insertions = (insertions ?? 0) + row.insertions
    if (row.deletions !== null) deletions = (deletions ?? 0) + row.deletions
    if (row.commits !== null) commits = (commits ?? 0) + row.commits
  }

  return {
    all,
    shown: all.filter(row => speaks(row, now, quiet)).slice(0, ROWS_SHOWN),
    blocked: all.filter(row => row.status === 'blocked').length,
    // Worktrees where the runner counted them, which is what the app shows;
    // the `done` rows of a runner that did not, which is all it can say. A
    // failed turn stays inside the total either way: `failed` is a subset of
    // `review`, and the card subtracts it for its own clause. See `Fleet.review`.
    review: (counts?.reviews ?? 0) +
      all.filter(row => row.status === 'done' && !(reviewed(row, counts) && failedOf(row) !== true)).length,
    failed: all.filter(row => failedOf(row) === true).length,
    // Only the working rows that still speak. Working is the one tier that is
    // a claim about now, and a row quiet for `ROW_QUIET_AFTER_MS` is one
    // nothing has vouched for in that long: a runner that went down stops
    // speaking without saying so. Counted over every row, a dead runner's
    // agents stayed "in flight" for `ROW_RETENTION_MS`, a day, while any other
    // runner kept the card moving. The same `speaks` the lines use, so a row
    // leaves the lines and the count together. Blocked and done are latched
    // and are counted at any age; `more` still owns up to the quiet row.
    //
    // A runner that stopped beating (`quietOf`) leaves "in flight" the same
    // way, a quarter of an hour in rather than an hour.
    working: all.filter(row => row.status === 'working' && speaks(row, now, quiet)).length,
    needsYou: counts === null
      ? null
      : counts.total + all.filter(row => row.status === 'blocked' && !covered(row, counts)).length,
    insertions,
    deletions,
    commits,
    quiet: quiet.names,
  }
}

/// How long a row has been in its tier at `now`, in WHOLE seconds.
///
/// Seconds, and floored, because that is how the daemon measures the same wait
/// for `rank` (`farcooler_core::feed::rank`, `state_age.as_secs()`), and the
/// app's widgets sort by that rank. Sorted on milliseconds, two agents that
/// entered a tier within one second of each other were ordered by the wait on
/// the card and by terminal in the widget, so the two could lead with
/// different agents (ov-166). Equal seconds fall to the terminal on both.
function waited(row: AgentRow, now: number): number {
  return Math.floor((now - (row.status_since ?? row.updated_at)) / 1000)
}

/// Whether a row's runner has already counted it, in its own `needsYou`.
///
/// By the runner of the row's daemon when the row names one — its install id
/// where that token sent one (migration 0013), else the token itself — and by
/// its runner label when it predates migration 0012 and does not.
function covered(row: AgentRow, counts: Counts): boolean {
  if (row.daemon_id === null) return counts.labels.has(row.machine ?? '')
  const runner = counts.runners.get(row.daemon_id) ?? `daemon:${row.daemon_id}`
  return counts.counting.has(runner)
}

/// Whether a row's runner has already counted it in its own `reviews`: the
/// same attribution as `covered`, against the runners that sent a review count.
function reviewed(row: AgentRow, counts: Counts | null): boolean {
  if (counts === null) return false
  if (row.daemon_id === null) return counts.reviewLabels.has(row.machine ?? '')
  const runner = counts.runners.get(row.daemon_id) ?? `daemon:${row.daemon_id}`
  return counts.reviewing.has(runner)
}

/// The header, in the words the lock screen shows: `2 need you · 3 in flight`.
///
/// Composed here and not on the phone ONLY because it is also the alert on a
/// start, and an alert is a string APNs carries rather than a state the card
/// renders. The card gets the three numbers and writes its own sentence — see
/// `ActivityState.blocked` — so this is not a second copy of the card's wording,
/// it is the one place a sentence is genuinely required.
///
/// Empty clauses are dropped rather than written as zero. "0 need you" is worse
/// than silence on a lock screen, and a fleet with nothing in any tier gets a
/// fallback rather than an empty string, because an alert with no title is an
/// alert iOS may draw as a blank banner.
export function fleetHeader(fleet: Fleet): string {
  const parts: string[] = []
  // The per-runner count when any machine sent one, and the blocked rows when
  // none did — the same fallback the card makes. See `composeFleet`.
  const waiting = fleet.needsYou ?? fleet.blocked
  if (waiting > 0) parts.push(`${waiting} need${waiting === 1 ? 's' : ''} you`)
  // A turn that died is not a calm "to review": it is its own clause, after
  // what needs you, and out of the review count. See `Fleet.failed`.
  if (fleet.failed > 0) parts.push(`${fleet.failed} failed`)
  const reviews = fleet.review - fleet.failed
  if (reviews > 0) parts.push(`${reviews} to review`)
  if (fleet.working > 0) parts.push(`${fleet.working} in flight`)
  return parts.length > 0 ? parts.join(' · ') : 'Your agents'
}

/// Fill in the fleet half of a card's state, up to the byte budget.
///
/// The headline is already on `state` and is left alone: an app too old to know
/// about rows reads exactly what it always read, and one that knows about them
/// draws the first row and the headline as the same thing.
///
/// Rows are added one at a time and measured as they go. `STATE_BUDGET` is not
/// belt and braces — every length bound in the arithmetic behind `ROWS_SHOWN`
/// belongs to a runner that ships separately from this worker, so a build that
/// widened one of them could otherwise put this payload over the cap, where APNs
/// does not truncate it but refuses it outright.
export function withFleet(state: ActivityState, fleet: Fleet, plan: PlanLead | null = null): ActivityState {
  state.blocked = fleet.blocked
  state.review = fleet.review
  // Only when a turn failed: an absent count is zero to an app that knows it,
  // and nothing at all to one that does not. See `ActivityState.failedTurns`.
  if (fleet.failed > 0) state.failedTurns = fleet.failed
  else delete state.failedTurns
  state.working = fleet.working
  // How the HEADLINE's turn ended, whichever row that is. Set here because
  // both callers have settled the headline by now, and the row is in `all`.
  const lead = failedOf(fleet.all.find(row => row.terminal === state.terminal))
  if (lead !== undefined) state.failed = lead
  else delete state.failed
  // Absent, never 0, when no machine has a fresh count: the app then reads
  // `blocked` as it always did, and a 0 here would say nothing needs anyone.
  if (fleet.needsYou !== null) state.needsYou = fleet.needsYou
  if (fleet.insertions !== null) state.insertions = fleet.insertions
  if (fleet.deletions !== null) state.deletions = fleet.deletions
  if (fleet.commits !== null) state.commits = fleet.commits
  // Before the rows, so the byte budget prices it: a name is at most 64
  // characters (`heartbeat`), and eight of them can cost the card a row,
  // never the card. Past two the card counts rather than names anyway.
  if (fleet.quiet.length > 0) state.quiet = fleet.quiet.slice(0, 8)
  state.plan = plan ?? undefined // ov-310; priced by the budget below, as `quiet` is

  const rows: ActivityRow[] = []
  for (const row of fleet.shown) {
    rows.push({
      terminal: row.terminal,
      label: row.label ?? '',
      machine: row.machine ?? '',
      ...(row.workspace ? { workspace: row.workspace } : {}),
      status: row.status ?? '',
      detail: row.detail ?? '',
      ...(row.insertions !== null ? { insertions: row.insertions } : {}),
      ...(row.deletions !== null ? { deletions: row.deletions } : {}),
      ...(row.commits !== null ? { commits: row.commits } : {}),
      ...(row.started_at !== null ? { startedAt: row.started_at } : {}),
      updatedAt: row.updated_at,
      ...(row.trace ? { trace: row.trace } : {}),
      // Never without the trace it places. See migration 0009.
      ...(row.trace && row.trace_anchor !== null ? { traceAnchor: row.trace_anchor } : {}),
      // Only on a `done` row whose runner said. See `failedOf`.
      ...(failedOf(row) !== undefined ? { failed: failedOf(row) } : {}),
    })
    if (new TextEncoder().encode(JSON.stringify({ ...state, rows })).length > STATE_BUDGET) {
      rows.pop()
      break
    }
  }
  state.rows = rows
  // Everybody the card has no line for, which is the fleet minus the lines and
  // not the fleet minus `ROWS_SHOWN`: a row dropped for the byte budget, and a
  // row that has gone quiet, are both agents this card is not naming.
  state.more = Math.max(0, fleet.all.length - rows.length)
  return state
}
