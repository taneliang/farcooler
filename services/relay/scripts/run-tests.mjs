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
// before. The retry is announced on stderr, never silent. A run that stopped on the runtime
// itself, its only unhandled errors a drop or vitest's worker RPC stalling, and its reported
// failures all ones a rerun may forgive, is retried whole once the same way (runtimeGaveWay).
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
//
// Under the landing gate (GATE_VITEST_DIR set, ov-1807) the per-test rerun is the gate's instead:
// each run, after its whole-run retry, is written there (scripts/gate-vitest-record.mjs) and
// scripts/gate-flaky.py reruns each failing test alone 3 times, then on the landing base. Both
// runs always run, so the gate sees every failure.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { gateRecord } from '../../../scripts/gate-vitest-record.mjs'

export const DROPPED = /Network connection lost/
export const TIMED_OUT = /(Test|Hook) timed out in \d+ms/
// The pool's RPC to vitest stalling (birpc's 60 s limit), seen under load beside the test timeouts.
// That limit is birpc's default inside workerd (vitest 3.2's createRuntimeRpc, given only post/on by
// vitest-pool-workers 0.8): no vitest or pool option sets it, so it cannot be sized for load like
// testTimeout. A file that hit it is rerun alone instead (see rerunnable).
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
export function rerunnable(report, limit = RERUN_LIMIT) {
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
  return found.length > 0 && found.length <= limit ? found : null
}

// True when the run ended because the runtime under it gave way, not on anything the code did:
// every unhandled error vitest caught is workerd dropping its connection or vitest's worker RPC
// stalling past its 60 s, and every failure the report shows (if any) is one a rerun may forgive.
//
// Such a run did not run the whole suite (untrusted says so), so no per-test rerun may forgive
// it; but before ov-1786 ov-1772's whole-run retry would have caught it, and it should again.
// Seen at load ~40 with other sessions on the host (Dec 10, 16:58): '[vitest-worker]: Timeout
// calling "onTaskUpdate"' (unhandled) and one test timed out in test/migrations.test.ts, and
// 21 of 27 files never ran. Retried whole, once: the retry must then pass, or be forgiven on
// its own, complete, report.
export function runtimeGaveWay(report, facts) {
  const unhandled = facts?.unhandled ?? []
  if (!report || !unhandled.length) return false
  if (!unhandled.every((m) => (DROPPED.test(m) || STALLED.test(m)) && !/AssertionError/.test(m))) return false
  const failed = (report.testResults ?? []).some((f) => (f.status === 'failed' && f.message) || (f.assertionResults ?? []).some((t) => t.status === 'failed'))
  return !failed || rerunnable(report, Infinity) !== null
}

// A `-t` pattern matching exactly the test named `name`. vitest matches it against the
// test's full name, which may carry the file's own name in front, so it is anchored at
// the end only.
export function namePattern(name) {
  return `${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
}

const ROOT = fileURLToPath(new URL('..', import.meta.url))

// `report` with each failed test's error messages (run-facts-reporter.mjs's `messages`) put in
// front of its failureMessages. Those are the errors' stacks, and under vitest-pool-workers a
// timeout's stack is 'Error: STACK_TRACE_ERROR' and frames, its 'Test timed out' only in its
// message: without this no real timeout was ever rerun.
export function withMessages(report, facts) {
  const byFile = facts?.messages
  if (!report || !byFile) return report
  for (const file of report.testResults ?? []) {
    for (const t of file.assertionResults ?? []) {
      const extra = byFile[file.name]?.[t.fullName]
      if (t.status === 'failed' && extra?.length) t.failureMessages = [...extra, ...(t.failureMessages ?? [])]
    }
  }
  return report
}

function vitest(args) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-vitest-'))
  const out = join(dir, 'report.json')
  try {
    const bin = fileURLToPath(new URL('../node_modules/.bin/vitest', import.meta.url))
    const factsOut = `${out}.facts.json`
    const reporter = fileURLToPath(new URL('./run-facts-reporter.mjs', import.meta.url))
    const r = spawnSync(bin, ['run', ...args, '--reporter=default', '--reporter=json', `--reporter=${reporter}`, `--outputFile.json=${out}`], {
      stdio: 'inherit',
      cwd: ROOT,
    })
    const read = (f) => {
      try {
        return JSON.parse(readFileSync(f, 'utf8'))
      } catch {
        return null
      }
    }
    const report = read(out)
    const facts = read(factsOut)
    return { code: r.status ?? 1, report: withMessages(report, facts), facts }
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

// Why a failed run's report cannot be trusted to name all that went wrong in it, or null
// when it can: the run had no unhandled error, was not interrupted, and every file it was
// asked to run finished and is in the report. `facts` is what run-facts-reporter.mjs wrote.
//
// The JSON report alone is not enough (ov-1786 review): it leaves out unhandled errors and
// files that never ran. On Dec 10 workerd died ('Error running worker: Network connection
// lost', unhandled) after one file and 26 never ran; one timeout in that one file, rerun
// alone and passing, would otherwise have passed the whole run.
//
// `expected`, when given, is the files the first run was asked to run: after a whole-run retry
// the retry must have been asked for every one of them too, not only finish what it was asked.
export function untrusted(report, facts, expected = []) {
  if (!report) return 'vitest wrote no JSON report'
  if (!facts) return 'vitest did not say which files it was asked to run'
  const asked = new Set(facts.specs ?? [])
  const left = expected.filter((f) => !asked.has(f))
  if (left.length) return `the retry was asked to run ${left.length} file(s) fewer than the first run, first ${relative(ROOT, left[0]) || left[0]}`
  if (facts.unhandled?.length) return `${facts.unhandled.length} unhandled error(s): ${facts.unhandled[0].split('\n')[0]}`
  if (facts.reason === 'interrupted') return 'the run was interrupted'
  const finished = new Set(facts.finished ?? [])
  const reported = new Set((report.testResults ?? []).map((f) => f.name))
  const missing = (facts.specs ?? []).filter((f) => !finished.has(f) || !reported.has(f))
  if (missing.length) return `${missing.length} of ${facts.specs.length} file(s) did not finish, first ${relative(ROOT, missing[0]) || missing[0]}`
  if (!facts.specs?.length) return 'the run was asked to run no file'
  return null
}

export function runWithRetry(args, run = vitest, say = console.log) {
  let r = run(args)
  const first = r
  if (r.code !== 0 && r.report && onlyDroppedConnection(r.report)) {
    console.error(`\nrelay tests: workerd dropped its connection ("Network connection lost") and that and timeouts were the only failures; rerunning vitest run ${args.join(' ')} once (ov-1772)\n`)
    r = run(args)
  } else if (r.code !== 0 && runtimeGaveWay(r.report, r.facts)) {
    console.error(`\nrelay tests: the run stopped on the runtime (${r.facts.unhandled[0].split('\n')[0]}), not on a test's own failure; rerunning vitest run ${args.join(' ')} once, whole (ov-1786)\n`)
    r = run(args)
  }
  // Under the landing gate (ov-1807) the gate decides: it reruns each failing test alone 3 times, then on the
  // landing base, so this hands it the run and leaves the one-rerun forgiveness below to CI.
  if (process.env.GATE_VITEST_DIR) {
    gateRecord(ROOT, args, r)
    return r.code
  }
  if (r.code === 0) return 0
  const tests = r.report && rerunnable(r.report)
  if (!tests) return r.code
  // Only a run whose report explains its failure may be forgiven by reruns of what it names.
  const why = untrusted(r.report, r.facts, r === first ? [] : (first.facts?.specs ?? []))
  if (why) {
    say(`\nrelay tests: not rerunning the ${tests.length} test(s) that timed out or lost workerd's connection alone, because ${why}; the run fails (ov-1786)\n`)
    return r.code
  }
  if (rerunAlone(args, tests, run, say)) return 0
  return r.code
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Both runs, whatever the first did (ov-1807): the gate must see every failure to judge them.
  const isolated = runWithRetry([])
  const signal = runWithRetry(['--config', 'vitest.signal.config.ts'])
  process.exit(isolated || signal)
}
