// `npm test` for the relay: both vitest runs, each retried once if workerd dropped its connection (ov-1772).
//
// Under a loaded machine the local Worker runtime (workerd, under
// vitest-pool-workers) sometimes drops its connection and fails whichever test
// is running with "Network connection lost" — in one run it took 8 tests at
// once. That is the runtime, not the code under test, and rerunning passes.
//
// The retry is deliberately narrow. A run is retried, once, only when it failed
// AND every failure it reported (failed test or failed suite) carries that
// message. One assertion failure anywhere, a failure with any other message, or
// a failure vitest did not report in a form this can read, fails the run as
// before. The retry is announced on stderr, never silent, and a second drop
// fails the suite.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const DROPPED = /Network connection lost/

// True when `report` (vitest's --reporter=json output) shows failures, and
// every one of them is the runtime dropping its connection.
export function onlyDroppedConnection(report) {
  const messages = []
  for (const file of report.testResults ?? []) {
    if (file.status === 'failed' && file.message) messages.push(file.message)
    for (const t of file.assertionResults ?? []) {
      if (t.status === 'failed') messages.push((t.failureMessages ?? []).join('\n') || '(no message)')
    }
  }
  if (messages.length === 0) return false
  return messages.every((m) => DROPPED.test(m) && !/AssertionError/.test(m))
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
