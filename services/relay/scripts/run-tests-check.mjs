// Checks the retry rule of run-tests.mjs (ov-1772): `node scripts/run-tests-check.mjs`.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { namePattern, onlyDroppedConnection, RERUN_LIMIT, rerunAlone, rerunnable, runWithRetry } from './run-tests.mjs'

// Never write this check's made-up rows into a real gate's flaky log.
delete process.env.GATE_FLAKY_LOG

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
function fake(results) {
  const calls = []
  return {
    calls,
    run(args) {
      calls.push(args)
      return results.shift()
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
console.log('run-tests-check: ok')
