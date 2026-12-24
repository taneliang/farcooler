// The app's own Swift (modules/fc-device/ios/CrashSignature.swift, ov-2103)
// reads a MetricKit crash down to the signature the runner's tests read back,
// and src/faults/report.ts takes it. `test/fixtures/crash-report/metrickit-crash.json`
// has SENTINEL in every field that must not leave the phone.
//
// Needs a Swift compiler: a Mac's, or FC_SWIFTC names one (it is Foundation
// alone, so Linux's will do). native.yml's ios-simulator job runs it.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { crashReport } from '../src/faults/report.ts'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC ?? (process.platform === 'darwin' && (process.env.CI || spawnSync('swiftc', ['--version']).status === 0) ? 'swiftc' : null)
const fixture = name => JSON.parse(readFileSync(resolve(app, '../../test/fixtures/crash-report', name), 'utf8'))

test('MetricKit\'s crash is read down to its signature, and nothing else of it is kept', { skip: !swiftc && 'needs a Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-crash-'))
  try {
    const check = join(scratch, 'check')
    execFileSync(swiftc, ['-o', check, join(app, 'modules/fc-device/ios/CrashSignature.swift'), join(app, 'test/crash-check/main.swift')], { stdio: 'inherit' })
    const read = (diagnostic, ...name) => JSON.parse(execFileSync(check, name, { input: JSON.stringify(diagnostic), encoding: 'utf8' }))

    const crash = fixture('metrickit-crash.json')
    const signature = fixture('signature.json')
    for (const frame of signature.frames) delete frame.symbol
    const kept = read(crash, crash.diagnosticMetaData.objectiveCexceptionReason.exceptionName)
    assert.deepEqual(kept, signature)
    assert.doesNotMatch(JSON.stringify(kept), /SENTINEL/)
    assert.deepEqual(crashReport(kept), signature, 'the app\'s JavaScript takes it whole')

    const named = name => read(crash, name).exception_name
    assert.equal(read(crash).exception_name, '', 'a crash with no exception')
    assert.equal(named('NSRangeException: SENTINEL'), '', 'a message for a name')
    assert.equal(named('RCTFatalException: Unhandled JS Exception: SENTINEL'), 'RCTFatalException', 'React Native puts the error\'s message in the name')
    assert.equal(read({}), null)
    assert.equal(read({ callStackTree: { callStacks: [] } }), null)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
