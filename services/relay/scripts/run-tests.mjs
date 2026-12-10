// `npm test` for the relay: both vitest runs, each retried once if workerd dropped its connection (ov-1772).
//
// Under a loaded machine the local Worker runtime (workerd, under
// vitest-pool-workers) sometimes drops its connection and fails whichever test
// is running with "Network connection lost" — in one run it took 8 tests at
// once. That is the runtime, not the code under test, and rerunning passes.
//
// The retry is deliberately narrow. A run is retried, once, only when it failed
// AND every failure it reported (failed test or failed suite) carries that
// message, or follows such a failure in the same file (see onlyDroppedConnection). One assertion failure anywhere, a failure with any other message, or
// a failure vitest did not report in a form this can read, fails the run as
// before. The retry is announced on stderr, never silent, and a second drop
// fails the suite.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DROPPED = /Network connection lost/

const dropped = (m) => DROPPED.test(m) && !/AssertionError/.test(m)

// True when `report` (vitest's --reporter=json output) shows failures, and
// every one of them is the runtime dropping its connection, or comes after a
// drop in the same file.
//
// The second case is the drop's own fallout (ov-1779). The connection goes
// while the pool pops a test's isolated storage (`ensurePoppedActiveTryStorage`),
// so the tests after it in that file start from the database the dropped test
// left: on Dec 10 one drop in test/migrations.test.ts was followed by seven
// "table devices already exists" there, and the run was not retried. An
// assertion failure anywhere, a failure before the first drop in its file, or
// one in a file with no drop, still is not forgiven, and the rerun runs every test again, so a real failure fails it.
export function onlyDroppedConnection(report) {
  let failures = 0
  for (const file of report.testResults ?? []) {
    let afterDrop = false
    if (file.status === 'failed' && file.message) {
      failures++
      if (!dropped(file.message)) return false
      afterDrop = true
    }
    for (const t of file.assertionResults ?? []) {
      if (t.status !== 'failed') continue
      failures++
      const m = (t.failureMessages ?? []).join('\n') || '(no message)'
      if (dropped(m)) afterDrop = true
      else if (!afterDrop || /AssertionError/.test(m)) return false
    }
  }
  return failures > 0
}

function vitest(args) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-vitest-'))
  const out = join(dir, 'report.json')
  try {
    const bin = fileURLToPath(new URL('../node_modules/.bin/vitest', import.meta.url))
    const r = spawnSync(bin, ['run', ...args, '--reporter=default', '--reporter=json', `--outputFile.json=${out}`], { stdio: 'inherit' })
    let report = null
    try {
      report = JSON.parse(readFileSync(out, 'utf8'))
    } catch {}
    return { code: r.status ?? 1, report }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runWithRetry(args) {
  let r = vitest(args)
  if (r.code !== 0 && r.report && onlyDroppedConnection(r.report)) {
    console.error(`\nrelay tests: workerd dropped its connection ("Network connection lost") and that was the only failure; rerunning vitest run ${args.join(' ')} once (ov-1772)\n`)
    r = vitest(args)
  }
  return r.code
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exit(runWithRetry([]) || runWithRetry(['--config', 'vitest.signal.config.ts']))
}
