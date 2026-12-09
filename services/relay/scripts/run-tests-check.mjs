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
assert.equal(onlyDroppedConnection({}), false)
console.log('run-tests-check: ok')
