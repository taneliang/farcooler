// Real-speed measurements, recorded for perf-compare.mjs (ov-1773).
//
// A wall-clock or CPU-time number moves with the machine's load, so no check
// fails a landing on one: the landing gate runs on a shared Mac whose load
// reached 30 to 66 while four landings failed on timings unrelated to their
// change. Each such number is recorded here instead. The Perf workflow
// (.github/workflows/perf.yml), on main and nightly on a quiet CI runner,
// sets FARCOOLER_PERF_OUT and judges each recording against the stored
// baseline in perf-baseline.json. Without FARCOOLER_PERF_OUT a recording is
// only printed.
//
// What a busy machine can't move (DOM rows, nodes changed, reads made, page
// errors) stays a pass/fail check in the scripts that measure it.

import { appendFileSync } from 'node:fs'

/// Record `value` (in `unit`) for the check named `check`. The name is the
/// key in perf-baseline.json; `group` is the baseline section the Perf
/// workflow's step judges.
export function record(group, check, value, unit, detail = '') {
  console.log(`perf ${group}: ${check}: ${value} ${unit}${detail ? `  ${detail}` : ''}`)
  const out = process.env.FARCOOLER_PERF_OUT
  if (out) appendFileSync(out, JSON.stringify({ group, check, value, unit }) + '\n')
}
