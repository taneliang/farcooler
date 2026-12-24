// Bounds and clocks the relay's modules share (ov-310): a leaf, so a module
// can import them without importing `index.ts`, which imports it back.

/// How long a row stays in an account's roster before it is forgotten.
///
/// Twenty-four hours, and the number is the design's own rather than a round
/// one. A row's trace snaps to the shortest window that contains its activity —
/// 1h, 6h or 24h — so past a day it cannot contribute to any window the card can
/// draw, and it has nothing left to say. Purging at the design's own maximum is
/// the smallest number that loses nothing visible.
///
/// Applied LAZILY, on write, and per account on the account's own notice, so
/// the work is proportional to what is actually running. The one cron trigger
/// (`sweepQuiet`) reaches it only through `readFleet`, for accounts with a card
/// up.
export const ROW_RETENTION_MS = 24 * 60 * 60 * 1000

/// A pane's id, a UUID as every runner mints one: anything else a body calls a
/// `terminal` is dropped, since it is stored and sent to Apple (ov-2105).
const TERMINAL_ID = /^[A-Za-z0-9-]{1,64}$/
export function terminalOf(raw: unknown): string | undefined {
  return typeof raw === 'string' && TERMINAL_ID.test(raw) ? raw : undefined
}

/// How long a runner may be silent before it's quiet, in milliseconds: two
/// missed beats and five minutes' slack for a slow request. Fifteen minutes at
/// the shipped five-minute beat.
///
/// **A second statement of `RunnerPulse.quietAfter`** in AgentKit, which the
/// phone's widget and the watch judge `/v1/pulse` by. The card can't judge on
/// its own — it redraws only when the relay pushes it — so the relay has to
/// know when to push, and that is this. The two are pinned together by
/// `RunnerPulseTests` (15 minutes at 300 s) and by the 14- and 16-minute
/// tests in `a runner that stops beating, on the card`.
export function quietAfterMs(beatEvery: number): number {
  return (2 * beatEvery + 5 * 60) * 1000
}
