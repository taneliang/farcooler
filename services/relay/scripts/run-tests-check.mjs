// Checks the retry rule of run-tests.mjs (ov-1772): `node scripts/run-tests-check.mjs`.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { namePattern, onlyDroppedConnection, RERUN_LIMIT, rerunAlone, rerunnable, runtimeGaveWay, runWithRetry, untrusted, withMessages } from './run-tests.mjs'

// Never write this check's made-up rows into a real gate's flaky log.
delete process.env.GATE_FLAKY_LOG
// Nor hand a real gate's verdicts (ov-1807) the runs this check makes up.
delete process.env.GATE_VITEST_DIR

const lost = 'Error: Network connection lost'
const test = (status, msg) => ({ status, failureMessages: msg ? [msg] : [] })
const file = (assertionResults, extra = {}) => ({ status: assertionResults.some((t) => t.status === 'failed') ? 'failed' : 'passed', assertionResults, ...extra })

assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', lost), test('failed', lost), test('passed')])] }), true, 'drops alone are retried')
assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', lost), test('failed', 'AssertionError: expected 1 to be 2')])] }), false, 'an assertion failure beside a drop is not')
assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', 'AssertionError: Network connection lost')])] }), false, 'an assertion that mentions it is not')
assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', 'TypeError: x')])] }), false, 'another error is not')
assert.equal(onlyDroppedConnection({ testResults: [file([test('passed')])] }), false, 'no failure shown is not forgiven')
assert.equal(onlyDroppedConnection({ testResults: [{ status: 'failed', message: lost, assertionResults: [] }] }), true, 'a suite lost to a drop is retried')
// ov-1779: the gate's run on Dec 10. A drop while popping storage, then the
// rest of test/migrations.test.ts finds the database already migrated.
const exists = 'Error: D1_ERROR: table devices already exists at offset 13: SQLITE_ERROR'
assert.equal(
  onlyDroppedConnection({
    testResults: [
      file([test('passed'), test('failed', lost), test('failed', exists), test('failed', exists)]),
      file([test('passed'), test('failed', lost)]),
    ],
  }),
  true,
  'failures after a drop in the same file are its fallout',
)
assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', exists), test('failed', lost)])] }), false, 'a failure before the drop is not')
assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', lost)]), file([test('failed', exists)])] }), false, 'a failure in a file with no drop is not')
assert.equal(onlyDroppedConnection({ testResults: [{ status: 'failed', message: 'TypeError: x', assertionResults: [test('failed', lost)] }] }), false, 'a suite failing otherwise is not')
assert.equal(onlyDroppedConnection({}), false)

// ov-1786: a test that times out, or loses its connection after the whole-run retry, is rerun once, alone.
// A run whose facts (run-facts-reporter.mjs) say every file it reports was all it was asked
// to run, finished, with no unhandled error: what a fake result gets unless it brings its own.
const whole = (report) => {
  const names = (report?.testResults ?? []).map((f) => f.name)
  return { specs: names, finished: names, unhandled: [], reason: 'failed' }
}
function fake(results) {
  const calls = []
  return {
    calls,
    run(args) {
      calls.push(args)
      const r = results.shift()
      return 'facts' in r ? r : { ...r, facts: whole(r.report) }
    },
  }
}
const alone = (status) => ({ code: status === 'passed' ? 0 : 1, report: { testResults: [file([test(status)])] } })
const timeout = 'Error: Test timed out in 30000ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".'
const named = (status, msg, title, ancestors = ['a runner that stops beating, on the card']) => ({
  ...test(status, msg),
  title,
  ancestorTitles: ancestors,
  fullName: [...ancestors, title].join(' '),
  duration: 37302,
})
const relayFile = (assertionResults) => ({ ...file(assertionResults), name: `${process.cwd()}/test/relay.test.ts` })
assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', timeout)])] }), false, 'a timeout alone is rerun alone, not the whole run')
assert.equal(onlyDroppedConnection({ testResults: [file([test('failed', timeout), test('failed', lost)])] }), true, 'a timeout beside a drop does not block the whole-run retry')
assert.equal(rerunnable({ testResults: [file([test('failed', 'AssertionError: expected 1 to be 2'), test('failed', timeout)])] }), null, 'an assertion failure beside a timeout is not rerun')
assert.equal(rerunnable({ testResults: [file([test('failed', 'Error: Hook timed out in 10000ms. AssertionError')])] }), null)
assert.equal(rerunnable({ testResults: [file([test('failed', 'TypeError: x')])] }), null, 'another error is not rerun')
assert.equal(rerunnable({ testResults: [{ status: 'failed', message: timeout, assertionResults: [] }] }), null, 'a suite failing outside its tests is not')
// Seen twice in ten runs under 24 busy workers: the file never loads.
const stalled = 'Error: [vitest-worker]: Timeout calling "resolveId" with "["/x/test/relay.test.ts",null,"ssr"]"'
assert.deepEqual(
  rerunnable({ testResults: [{ status: 'failed', message: stalled, name: '/x/test/relay.test.ts', assertionResults: [] }] }).map((t) => [t.name, t.kind]),
  [[null, 'timed out loading']],
  'a file that stalled loading is rerun whole',
)
{
  const f = fake([{ code: 1, report: { testResults: [{ status: 'failed', message: stalled, name: `${process.cwd()}/test/relay.test.ts`, assertionResults: [] }] } }, alone('passed')])
  assert.equal(runWithRetry([], f.run, () => {}), 0)
  assert.deepEqual(f.calls[1], ['test/relay.test.ts'], 'with no -t')
}
assert.equal(rerunnable({ testResults: [file(Array.from({ length: RERUN_LIMIT + 1 }, () => test('failed', timeout)))] }), null, 'more than the limit is not')
assert.equal(rerunnable({ testResults: [file([test('passed')])] }), null)
assert.equal(rerunnable({ testResults: [file([test('failed', exists), test('failed', lost)])] }), null, 'a failure before a drop is not')
assert.deepEqual(
  rerunnable({ testResults: [file([test('failed', lost), test('failed', exists), test('failed', timeout)])] }).map((t) => t.kind),
  ['connection lost', 'failed after a dropped connection', 'timed out'],
)
// The pattern names one test, whatever vitest puts in front of its full name.
const p = new RegExp(namePattern('the needs-you count counts a pull request that two runners were both asked to review once (ov-590)'))
assert.ok(p.test('test/relay.test.ts /v1/notify and Live Activities the needs-you count counts a pull request that two runners were both asked to review once (ov-590)'))
assert.ok(!p.test('the needs-you count counts a pull request that two runners were both asked to review once (ov-590) again'))
assert.ok(!new RegExp(namePattern('a.b')).test('axb'))

// The gate's run on Dec 10 (ov-1777): a drop, the whole-run retry, then one drop and one timeout.
// Each is rerun alone, passes, and the run passes with a FLAKY line for each.
const pr = named('failed', lost, 'counts a pull request that two runners were both asked to review once (ov-590)', ['/v1/notify and Live Activities', 'the needs-you count'])
const unpaired = named('failed', timeout, 'takes a name back when its runner is unpaired on purpose')
{
  const said = []
  const f = fake([
    { code: 1, report: { testResults: [relayFile([test('failed', lost)])] } },
    { code: 1, report: { testResults: [relayFile([test('passed'), pr, unpaired])] } },
    alone('passed'),
    alone('passed'),
  ])
  assert.equal(runWithRetry([], f.run, (l) => said.push(l)), 0, 'the Dec 10 run passes on its reruns')
  assert.deepEqual(f.calls.slice(2), [
    ['test/relay.test.ts', '-t', namePattern(pr.fullName)],
    ['test/relay.test.ts', '-t', namePattern(unpaired.fullName)],
  ])
  const flaky = said.filter((l) => l.startsWith('FLAKY: '))
  assert.deepEqual(flaky, [
    'FLAKY: relay test/relay.test.ts > /v1/notify and Live Activities > the needs-you count > counts a pull request that two runners were both asked to review once (ov-590): first 37.3s (connection lost), rerun ' + flaky[0].match(/rerun (\S+)s/)[1] + 's (passed)',
    'FLAKY: relay test/relay.test.ts > a runner that stops beating, on the card > takes a name back when its runner is unpaired on purpose: first 37.3s (timed out), rerun ' + flaky[1].match(/rerun (\S+)s/)[1] + 's (passed)',
  ])
}
{
  // A timeout alone goes straight to its rerun, with the run's own args (the signal config) kept.
  const f = fake([{ code: 1, report: { testResults: [relayFile([unpaired])] } }, alone('passed')])
  assert.equal(runWithRetry(['--config', 'x.ts'], f.run, () => {}), 0)
  assert.deepEqual(f.calls[1].slice(0, 3), ['--config', 'x.ts', 'test/relay.test.ts'])
}
{
  // A rerun that fails, or that ran no test, fails the run with its original code.
  const said = []
  const f = fake([{ code: 7, report: { testResults: [relayFile([unpaired])] } }, alone('failed')])
  assert.equal(runWithRetry([], f.run, (l) => said.push(l)), 7)
  assert.ok(said.some((l) => l.startsWith('FAILED AGAIN: relay test/relay.test.ts > ')))
  assert.ok(!said.some((l) => l.startsWith('FLAKY: ')))
  const g = fake([{ code: 7, report: { testResults: [relayFile([unpaired])] } }, alone('skipped')])
  assert.equal(runWithRetry([], g.run, () => {}), 7, 'a rerun that ran nothing proves nothing')
}
{
  // An assertion failure is never rerun.
  const f = fake([{ code: 1, report: { testResults: [relayFile([unpaired, named('failed', 'AssertionError: expected 1 to be 2', 'x')])] } }])
  assert.equal(runWithRetry([], f.run, () => {}), 1)
  assert.equal(f.calls.length, 1)
}
{
  // GATE_FLAKY_LOG gets gate-flaky.py's row for each FLAKY test, header first.
  const dir = mkdtempSync(join(tmpdir(), 'relay-flaky-check-'))
  try {
    const log = join(dir, 'flaky-log.tsv')
    const tests = rerunnable({ testResults: [relayFile([unpaired])] })
    assert.equal(rerunAlone([], tests, () => alone('passed'), () => {}, log), true)
    assert.equal(rerunAlone([], tests, () => alone('passed'), () => {}, log), true)
    const rows = readFileSync(log, 'utf8').trim().split('\n')
    assert.equal(rows[0], 'date\tbinary\ttest\tfirst_secs\trerun_secs\tfirst_result')
    assert.equal(rows.length, 3)
    assert.match(rows[1], /^\d{4}-\d\d-\d\d\trelay:test\/relay\.test\.ts\ta runner that stops beating, on the card > takes a name back when its runner is unpaired on purpose\t37\.3\t\d+\.\d\ttimed out$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
{
  // The review of ov-1786: a run the JSON report does not fully explain is never forgiven by
  // reruns of what it names. The Dec 10 run where workerd died after one file (an unhandled
  // error) and 26 files never ran, with one timeout in the file that did run:
  const ran = relayFile([test('passed'), unpaired])
  const others = Array.from({ length: 26 }, (_, i) => `${process.cwd()}/test/other-${i}.test.ts`)
  const died = { specs: [ran.name, ...others], finished: [ran.name], unhandled: ['Error running worker: Network connection lost'], reason: 'failed' }
  const said = []
  // It is run again whole, once; when workerd dies in that one too, the run fails.
  const f = fake([{ code: 1, report: { testResults: [ran] }, facts: died }, { code: 1, report: { testResults: [ran] }, facts: died }, alone('passed')])
  assert.equal(runWithRetry([], f.run, (l) => said.push(l)), 1, 'workerd dying mid-run fails it, whatever the rerun does')
  assert.deepEqual(f.calls, [[], []], 'the whole run twice, and nothing rerun alone')
  assert.ok(said.some((l) => /not rerunning .* because 1 unhandled error\(s\): Error running worker: Network connection lost/.test(l)))
  // Each half on its own is enough to refuse.
  const report = { testResults: [ran] }
  assert.match(untrusted(report, { ...died, specs: [ran.name] }), /^1 unhandled error/)
  assert.match(untrusted(report, { ...died, unhandled: [] }), /^26 of 27 file\(s\) did not finish, first test\/other-0\.test\.ts$/)
  // A file vitest says finished but the JSON report left out is missing too.
  assert.match(untrusted(report, { ...died, unhandled: [], finished: [ran.name, ...others] }), /^26 of 27/)
  assert.equal(untrusted(report, null), 'vitest did not say which files it was asked to run', 'no facts, no forgiveness')
  assert.equal(untrusted(null, whole(report)), 'vitest wrote no JSON report')
  assert.equal(untrusted(report, { ...whole(report), reason: 'interrupted' }), 'the run was interrupted')
  assert.equal(untrusted(report, whole(report)), null, 'a whole run is trusted')
  // After ov-1772's whole-run retry, it is the retry's facts that count.
  const g = fake([
    { code: 1, report: { testResults: [relayFile([test('failed', lost)])] } },
    { code: 1, report: { testResults: [ran] }, facts: { ...died, unhandled: [] } },
  ])
  assert.equal(runWithRetry([], g.run, () => {}), 1, 'a retry that ran fewer files than asked fails')
  assert.equal(g.calls.length, 2)
  // A retry asked for fewer files than the first run is not trusted either, even when it
  // finished all it was asked and shows only one timeout: it is measured against the first.
  const short = { specs: [ran.name], finished: [ran.name], unhandled: [], reason: 'failed' }
  const k = fake([
    { code: 1, report: { testResults: [relayFile([test('failed', lost)])] }, facts: { ...died, unhandled: [] } },
    { code: 1, report: { testResults: [ran] }, facts: short },
    alone('passed'),
  ])
  const saidK = []
  assert.equal(runWithRetry([], k.run, (l) => saidK.push(l)), 1, 'a retry asked for fewer files than the first run fails')
  assert.equal(k.calls.length, 2, 'nothing rerun alone')
  assert.ok(saidK.some((l) => /retry was asked to run 26 file\(s\) fewer than the first run/.test(l)))
  assert.equal(untrusted(report, short, died.specs).startsWith('the retry was asked to run 26'), true)
  assert.equal(untrusted(report, short), null, 'without a first run to compare, its own facts count')
  // A nonzero exit with no failure in the report is not explained by it, and fails.
  const h = fake([{ code: 1, report: { testResults: [relayFile([test('passed')])] } }])
  assert.equal(runWithRetry([], h.run, () => {}), 1)
}
{
  // Under vitest-pool-workers a real timeout's failureMessages is its stack, which says
  // STACK_TRACE_ERROR and not 'timed out' (seen on a real run): only the facts' message does.
  const real = { ...named('failed', 'Error: STACK_TRACE_ERROR\n    at task (chunk-hooks.js:638:27)', 'takes a name back when its runner is unpaired on purpose') }
  const report = { testResults: [relayFile([real])] }
  assert.equal(rerunnable(report), null, 'the stack alone is not known to be a timeout')
  const facts = { ...whole(report), messages: { [report.testResults[0].name]: { [real.fullName]: ['Test timed out in 30000ms.'] } } }
  assert.deepEqual(rerunnable(withMessages(report, facts)).map((t) => t.kind), ['timed out'])
  assert.equal(withMessages(null, facts), null)
}
{
  // ov-1786, Dec 10 16:58, load ~40: vitest's worker RPC stalled (unhandled) while one test timed
  // out in test/migrations.test.ts, and 21 of 27 files never ran. Not forgiven by a rerun of the
  // one test; run again whole, and a complete retry decides.
  const migrations = { ...file([test('passed'), named('failed', timeout, 'are all additive from 0002 on', ['migrations'])]), name: `${process.cwd()}/test/migrations.test.ts` }
  const others = Array.from({ length: 26 }, (_, i) => `${process.cwd()}/test/other-${i}.test.ts`)
  const stall = 'Error: [vitest-worker]: Timeout calling "onTaskUpdate"'
  const stopped = { specs: [migrations.name, ...others], finished: [migrations.name], unhandled: [stall.replace('Error: ', '')], reason: 'failed' }
  const all = { testResults: [migrations, ...others.map((name) => ({ ...file([test('passed')]), name }))] }
  assert.equal(runtimeGaveWay({ testResults: [migrations] }, stopped), true)
  const f = fake([{ code: 1, report: { testResults: [migrations] }, facts: stopped }, { code: 0, report: all }])
  assert.equal(runWithRetry([], f.run, () => {}), 0, 'a complete retry that passes passes')
  assert.equal(f.calls.length, 2)
  // A complete retry that has one timeout of its own is forgiven by its rerun alone.
  const g = fake([{ code: 1, report: { testResults: [migrations] }, facts: stopped }, { code: 1, report: { testResults: [migrations, ...all.testResults.slice(1)] } }, alone('passed')])
  assert.equal(runWithRetry([], g.run, () => {}), 0)
  assert.equal(g.calls[2][1], '-t')
  // Nothing but the runtime: workerd dying with no failure in the report is retried too.
  assert.equal(runtimeGaveWay({ testResults: [relayFile([test('passed')])] }, { ...stopped, unhandled: ['Error running worker: Network connection lost'] }), true)
  // Anything else unhandled, or an assertion failure beside the stall, is not.
  assert.equal(runtimeGaveWay({ testResults: [migrations] }, { ...stopped, unhandled: [stall, 'TypeError: x'] }), false)
  assert.equal(runtimeGaveWay({ testResults: [relayFile([named('failed', 'AssertionError: expected 1 to be 2', 'x')])] }, stopped), false)
  assert.equal(runtimeGaveWay({ testResults: [migrations] }, { ...stopped, unhandled: [] }), false, 'no unhandled error: the per-test path decides')
  assert.equal(runtimeGaveWay(null, stopped), false)
  const h = fake([{ code: 1, report: { testResults: [migrations] }, facts: { ...stopped, unhandled: ['TypeError: x'] } }])
  assert.equal(runWithRetry([], h.run, () => {}), 1)
  assert.equal(h.calls.length, 1, 'and is not retried')
  // Only one whole-run retry: a drop retried by ov-1772 that then stalls fails.
  const k = fake([{ code: 1, report: { testResults: [relayFile([test('failed', lost)])] } }, { code: 1, report: { testResults: [migrations] }, facts: stopped }])
  assert.equal(runWithRetry([], k.run, () => {}), 1)
  assert.equal(k.calls.length, 2)
}
console.log('run-tests-check: ok')
