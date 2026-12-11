// `npm test` for the relay: both vitest runs, each retried once if workerd dropped its connection (ov-1772),
// and then any test that timed out or lost its connection rerun once, alone (ov-1786).
//
// Under a loaded machine the local Worker runtime (workerd, under
// vitest-pool-workers) sometimes drops its connection and fails whichever test
// is running with "Network connection lost" — in one run it took 8 tests at
// once. That is the runtime, not the code under test, and rerunning passes.
//
// The whole-run retry is deliberately narrow. A run is retried, once, only when it failed
// AND every failure it reported (failed test or failed suite) carries that
// message, or follows such a failure in the same file, or timed out (see onlyDroppedConnection).
// One assertion failure anywhere, a failure with any other message, or
// a failure vitest did not report in a form this can read, fails the run as
// before. The retry is announced on stderr, never silent.
//
// Then the per-test rerun (ov-1786), the relay's half of scripts/gate-flaky.py. On Dec 10
// a runner-only landing's gate failed here at load ~28: after the whole-run retry, one test
// lost its connection again and another, which takes half a second, sat for 37 s and hit
// the 30 s test timeout. Neither is the code under test, and a landing that never touched
// the relay failed on them. So when what is left is only timeouts and drops (and a drop's
// fallout), and no more than RERUN_LIMIT of them, each of those tests is rerun once, alone
// (its file, `-t` naming it), after the main run is over. A pass prints
//
//     FLAKY: relay test/relay.test.ts > <describe> > <test>: first 37.3s (timed out), rerun 4.1s (passed)
//
// which the lane gate copies into its summary (and GATE_FLAKY_LOG, when set, gets the same
// row gate-flaky.py writes). A rerun that fails prints FAILED AGAIN and the run fails with
// its original code. An assertion failure anywhere is never rerun.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DROPPED = /Network connection lost/
export const TIMED_OUT = /(Test|Hook) timed out in \d+ms/
// The pool's RPC to vitest stalling (birpc's 60 s limit), seen under load beside the test timeouts.
export const STALLED = /\[vitest-worker\]: Timeout calling "/
// More than this many timeouts and drops is a runtime in trouble, or a real hang, not a flake:
// the run fails as it is rather than spend a workerd start-up per test on it.
export const RERUN_LIMIT = 8

const dropped = (m) => DROPPED.test(m) && !/AssertionError/.test(m)
const timedOut = (m) => TIMED_OUT.test(m) && !/AssertionError/.test(m)
const message = (t) => (t.failureMessages ?? []).join('\n') || '(no message)'

// True when `report` (vitest's --reporter=json output) shows failures, at least one of
// them the runtime dropping its connection, and every one of them a drop, a timeout, or
// a failure after a drop in the same file.
//
// The third case is the drop's own fallout (ov-1779). The connection goes
// while the pool pops a test's isolated storage (`ensurePoppedActiveTryStorage`),
// so the tests after it in that file start from the database the dropped test
// left: on Dec 10 one drop in test/migrations.test.ts was followed by seven
// "table devices already exists" there, and the run was not retried. An
// assertion failure anywhere, a failure before the first drop in its file, or
// one in a file with no drop, still is not forgiven, and the rerun runs every test again, so a real failure fails it.
export function onlyDroppedConnection(report) {
  let failures = 0
  let drops = 0
  for (const file of report.testResults ?? []) {
    let afterDrop = false
    if (file.status === 'failed' && file.message) {
      failures++
      if (!dropped(file.message)) return false
      afterDrop = true
      drops++
    }
    for (const t of file.assertionResults ?? []) {
      if (t.status !== 'failed') continue
      failures++
      const m = message(t)
      if (dropped(m)) {
        afterDrop = true
        drops++
      } else if (timedOut(m)) continue
      else if (!afterDrop || /AssertionError/.test(m)) return false
    }
  }
  return failures > 0 && drops > 0
}

// The tests to rerun alone (ov-1786), or null when the run's failures are not all ones a
// rerun may forgive: each failed test is a timeout, a drop, or a drop's fallout (as above),
// no suite failed outside its tests but for a stalled load (then the file is rerun whole,
// `name` null), and there are at most RERUN_LIMIT of them.
// Each is { file, name, seconds, kind }, `name` being vitest's full name (describes and
// title, space-joined), the string `-t` matches against.
export function rerunnable(report) {
  const found = []
  for (const file of report.testResults ?? []) {
    if (file.status === 'failed' && file.message) {
      // A file the pool could not even load because its channel to vitest stalled
      // ('[vitest-worker]: Timeout calling "resolveId"', twice in ten runs under 24 busy
      // workers) is rerun alone as a whole file. Any other suite failure is not rerun.
      if (!STALLED.test(file.message) || /AssertionError/.test(file.message)) return null
      if ((file.assertionResults ?? []).some((t) => t.status === 'failed' && /AssertionError/.test(message(t)))) return null
      found.push({ file: file.name, name: null, title: '(the whole file, which did not load)', seconds: (file.endTime - file.startTime) / 1000 || 0, kind: 'timed out loading' })
      continue
    }
    let afterDrop = false
    for (const t of file.assertionResults ?? []) {
      if (t.status !== 'failed') continue
      const m = message(t)
      let kind
      if (timedOut(m)) kind = 'timed out'
      else if (dropped(m)) {
        kind = 'connection lost'
        afterDrop = true
      } else if (afterDrop && !/AssertionError/.test(m)) kind = 'failed after a dropped connection'
      else return null
      const name = t.fullName ?? [...(t.ancestorTitles ?? []), t.title].join(' ')
      found.push({ file: file.name, name, title: [...(t.ancestorTitles ?? []), t.title].join(' > '), seconds: (t.duration ?? 0) / 1000, kind })
    }
  }
  return found.length > 0 && found.length <= RERUN_LIMIT ? found : null
}

// A `-t` pattern matching exactly the test named `name`. vitest matches it against the
// test's full name, which may carry the file's own name in front, so it is anchored at
// the end only.
export function namePattern(name) {
  return `${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
}

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function vitest(args) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-vitest-'))
  const out = join(dir, 'report.json')
  try {
    const bin = fileURLToPath(new URL('../node_modules/.bin/vitest', import.meta.url))
    const r = spawnSync(bin, ['run', ...args, '--reporter=default', '--reporter=json', `--outputFile.json=${out}`], { stdio: 'inherit', cwd: ROOT })
    let report = null
    try {
      report = JSON.parse(readFileSync(out, 'utf8'))
    } catch {}
    return { code: r.status ?? 1, report }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// The row scripts/gate-flaky.py appends to the gate's flaky log, with `relay:<file>` as the binary.
function record(rows, log) {
  const today = new Date().toISOString().slice(0, 10)
  const header = existsSync(log) && readFileSync(log, 'utf8') ? '' : 'date\tbinary\ttest\tfirst_secs\trerun_secs\tfirst_result\n'
  appendFileSync(log, header + rows.map((r) => `${today}\trelay:${r.where}\t${r.title}\t${r.seconds.toFixed(1)}\t${r.rerun.toFixed(1)}\t${r.kind}\n`).join(''))
}

// Rerun each test `rerunnable` named, once, alone; true when every rerun passed.
export function rerunAlone(args, tests, run = vitest, say = console.log, log = process.env.GATE_FLAKY_LOG) {
  say(`\nrelay tests: ${tests.length} test(s) timed out or lost workerd's connection; rerunning each once, alone, now that the main run is over (ov-1786)\n`)
  const flaky = []
  const still = []
  for (const t of tests) {
    const where = relative(ROOT, t.file) || t.file
    const started = Date.now()
    const r = run(t.name === null ? [...args, where] : [...args, where, '-t', namePattern(t.name)])
    const ran = r.report?.testResults?.flatMap((f) => f.assertionResults ?? []).filter((a) => a.status !== 'skipped' && a.status !== 'pending') ?? []
    const row = { ...t, where, rerun: (Date.now() - started) / 1000 }
    // A rerun that ran nothing proves nothing.
    ;(r.code === 0 && ran.length > 0 ? flaky : still).push(row)
  }
  for (const r of flaky) say(`FLAKY: relay ${r.where} > ${r.title}: first ${r.seconds.toFixed(1)}s (${r.kind}), rerun ${r.rerun.toFixed(1)}s (passed)`)
  for (const r of still) say(`FAILED AGAIN: relay ${r.where} > ${r.title}: first ${r.seconds.toFixed(1)}s (${r.kind}), rerun ${r.rerun.toFixed(1)}s (failed)`)
  if (flaky.length && log) {
    try {
      record(flaky, log)
    } catch (e) {
      say(`relay tests: could not append to ${log}: ${e.message}`)
    }
  }
  return still.length === 0
}

export function runWithRetry(args, run = vitest, say = console.log) {
  let r = run(args)
  if (r.code !== 0 && r.report && onlyDroppedConnection(r.report)) {
    console.error(`\nrelay tests: workerd dropped its connection ("Network connection lost") and that and timeouts were the only failures; rerunning vitest run ${args.join(' ')} once (ov-1772)\n`)
    r = run(args)
  }
  if (r.code === 0 || !r.report) return r.code
  const tests = rerunnable(r.report)
  if (tests && rerunAlone(args, tests, run, say)) return 0
  return r.code
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(runWithRetry([]) || runWithRetry(['--config', 'vitest.signal.config.ts']))
}
