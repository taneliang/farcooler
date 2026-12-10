// Checks the retry rule of run-tests.mjs (ov-1772): `node scripts/run-tests-check.mjs`.
import assert from 'node:assert/strict'
import { onlyDroppedConnection } from './run-tests.mjs'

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
console.log('run-tests-check: ok')
