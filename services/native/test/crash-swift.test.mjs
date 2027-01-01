// The app's own Swift (modules/fc-device/ios/CrashSignature.swift, ov-2103)
// reads a MetricKit crash down to the signature the runner's tests read back,
// and src/faults/report.ts takes it. `test/fixtures/crash-report/metrickit-crash.json`
// has SENTINEL in every field that must not leave the phone.
//
// Needs a Swift compiler: a Mac's, or FC_SWIFTC names one (it is Foundation
// alone, so Linux's will do). native.yml's ios-simulator job runs it.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { crashReport } from '../src/faults/report.ts'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.env.FC_SWIFTC ?? (process.platform === 'darwin' && (process.env.CI || spawnSync('swiftc', ['--version']).status === 0) ? 'swiftc' : null)
// Linux has `dladdr` only for a program that asks for GNU's.
const gnu = process.platform === 'linux' ? ['-Xcc', '-D_GNU_SOURCE'] : []
const fixture = name => JSON.parse(readFileSync(resolve(app, '../../test/fixtures/crash-report', name), 'utf8'))

test('MetricKit\'s crash is read down to its signature, and nothing else of it is kept', { skip: !swiftc && 'needs a Swift compiler' }, () => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-crash-'))
  try {
    const check = join(scratch, 'check')
    execFileSync(swiftc, [...gnu, '-o', check, join(app, 'modules/fc-device/ios/CrashSignature.swift'), join(app, 'test/crash-check/main.swift')], { stdio: 'inherit' })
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

    // An Objective-C exception nothing caught (ov-2312): its name, and where it was thrown in place of where the app ended.
    const threw = (env, ...name) => JSON.parse(execFileSync(check, name, { input: JSON.stringify(crash), encoding: 'utf8', env: { ...process.env, FC_PID: '41', ...env } }))
    const told = threw({ FC_THROWN: 'NSRangeException' })
    assert.equal(told.exception_name, 'NSRangeException', 'though MetricKit gave none')
    assert.deepEqual({ ...told, exception_name: '', frames: [] }, { ...signature, exception_name: '', frames: [] }, 'the rest is MetricKit\'s')
    assert.deepEqual(told.frames.map(frame => Object.keys(frame).sort()), told.frames.map(() => ['binary', 'depth', 'offset', 'own']))
    const own = told.frames.filter(frame => frame.own)
    assert.ok(own.length > 0 && own.every(frame => frame.binary === 'check'), 'the binary that threw is named, without its path')
    assert.ok(own.every(frame => frame.offset > 0 && frame.offset < statSync(check).size), 'an offset into it, and no address')
    assert.deepEqual(threw({ FC_THROWN: 'NSRangeException' }), told, 'the same wherever the system loads it')
    assert.deepEqual(crashReport(told), told, 'the app\'s JavaScript sends it whole')

    const deep = threw({ FC_THROWN: 'NSRangeException', FC_UNDER: '40' })
    assert.equal(deep.frames.length, 16, 'as many as the runner takes')
    assert.deepEqual(deep.frames.map(frame => frame.own), [...Array(15).fill(false), true], 'with the app\'s own frame, however deep')
    assert.ok(deep.frames[15].depth >= 40)
    assert.deepEqual(crashReport(deep), deep)

    const loud = threw({ FC_THROWN: 'NSRangeException: SENTINEL' }, 'NSInvalidArgumentException')
    assert.equal(loud.exception_name, 'NSInvalidArgumentException', 'a message for a name: MetricKit\'s is used')
    assert.doesNotMatch(JSON.stringify(loud), /SENTINEL/)
    assert.equal(threw({ FC_THROWN: 'RCTFatalException: Unhandled JS Exception: SENTINEL' }).exception_name, 'RCTFatalException')

    const bare = read(crash)
    assert.deepEqual(threw({ FC_THROWN: 'NSRangeException', FC_PID: '42' }), bare, 'another process\'s')
    assert.deepEqual(threw({ FC_THROWN: 'NSRangeException', FC_PID: '' }), bare, 'iOS 16 names no process')
    crash.diagnosticMetaData.appBuildVersion = '1094'
    assert.deepEqual(threw({ FC_THROWN: 'NSRangeException' }), read(crash), 'another build\'s process of the same number')
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
