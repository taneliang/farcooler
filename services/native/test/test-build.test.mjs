// The local test setup is in a test build and in no other (ov-2044): on a
// phone, 127.0.0.1:8787 is any app's, and the checks sign what it hands them.
// The app is exported both ways, as a release bundles it. The test build is
// the control: what the normal bundle must not hold has to be found there.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'

import { expoExport, updateArgs } from '../scripts/one-export.mjs'
import { linkTo } from '../src/links.ts'

const app = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const { checkPrebuilt, on, PACKAGE, SCHEME } = require('../test-build.js')
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-test-build-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

/// This process's environment, with the flag as given and no other setting of it.
function env(flag) {
  const { FC_TEST_BUILD: _, ...rest } = process.env
  return { ...rest, ...(flag === undefined ? {} : { FC_TEST_BUILD: flag }) }
}
const run = async (args, flag) => (await promisify(execFile)('npx', ['expo', ...args], { cwd: app, env: env(flag), maxBuffer: 1 << 26 })).stdout

/// Every file an export writes: each platform's Hermes bundle, and the DOM components' pages.
let exports = 0
async function exported(args, flag) {
  const out = join(scratch, `export-${++exports}`)
  await expoExport(args, out, { share: true, env: env(flag) })
  const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter(f => f.isFile()).map(f => join(f.parentPath, f.name))
  return { hbc: files.filter(f => f.endsWith('.hbc')), files: files.map(f => [f.slice(out.length + 1), readFileSync(f)]) }
}
const holding = (files, text) => files.filter(([, bytes]) => bytes.includes(text)).map(([name]) => name)

test('a normal bundle has no device check, no log and no loopback address', async () => {
  const normal = await exported(['export', '--platform', 'android', '--platform', 'ios'])
  // The test build one platform at a time: Android's is the export the page lock's tests use too.
  const [android, ios] = [await exported(updateArgs('android'), '1'), await exported(updateArgs('ios'), '1')]
  for (const { hbc } of [android, ios]) assert.equal(hbc.length, 1)
  const checks = { hbc: [...android.hbc, ...ios.hbc], files: [...android.files, ...ios.files] }
  for (const { hbc } of [normal, checks]) assert.equal(hbc.length, 2, 'a bundle for Android and one for iOS')
  for (const text of ['127.0.0.1:8787', '/session/options', '/passkey/login', 'fc-test-session', 'runner: needs', 'runner: thread', 'device: ', 'lock: tries', 'lock: control', 'ask=0', 'parts: tabs', 'parts: rows']) {
    assert.deepEqual(holding(normal.files, text), [], `a normal export holds "${text}"`)
    assert.equal(holding(checks.files, text).filter(f => f.endsWith('.hbc')).length, 2, `the test build holds "${text}" on both platforms`)
  }
  // The launch argument that runs the checks is iOS's alone (ov-1972).
  assert.deepEqual(holding(normal.files, 'fcRun'), [])
  assert.equal(holding(checks.files, 'fcRun').filter(f => f.endsWith('.hbc')).length, 1)
  // So is the one that tries the system's columns on an iPad (ov-2285).
  assert.deepEqual(holding(normal.files, 'fcColumns'), [])
  assert.equal(holding(checks.files, 'fcColumns').filter(f => f.endsWith('.hbc')).length, 1)
  // The page that tries to get out (ov-2046) is a file of its own.
  for (const text of ['fetch the file beside it', 'lock: framed']) {
    assert.deepEqual(holding(normal.files, text), [], `a normal export holds "${text}"`)
    assert.ok(holding(checks.files, text).length > 0)
  }
})

test('a test build is another app, and only FC_TEST_BUILD=1 makes one', async () => {
  const config = async flag => {
    const c = JSON.parse(await run(['config', '--json', '--type', 'public'], flag))
    return [c.scheme, c.android.package, c.ios.bundleIdentifier]
  }
  const real = ['farcooler-spike', 'com.farcooler.android.canary', 'com.farcooler.ios.canary']
  assert.deepEqual(await Promise.all([config(), config('0'), config('1')]), [real, real, [SCHEME, PACKAGE, PACKAGE]])
  assert.deepEqual([{}, { FC_TEST_BUILD: '' }, { FC_TEST_BUILD: 'true' }, { FC_TEST_BUILD: '1' }].map(on), [false, false, false, true])
  // The JavaScript's own copy of the scheme.
  assert.ok(readFileSync(join(app, 'src/test-setup/on.tsx'), 'utf8').includes(`scheme: '${SCHEME}'`))
})

test('a link opens the thing it names, and one to a check nothing in a normal build', () => {
  const at = (path, checks = []) => linkTo(`farcooler-spike://${path}`, checks)?.thing ?? null
  const checks = [{ name: 'Device', path: 'device' }]
  for (const path of ['device?run=1', 'device', 'core?run=1', 'lock?run=1']) assert.equal(at(path), null, path)
  assert.deepEqual([at('device?run=1', checks), at('device', checks)], [{ kind: 'check', id: 'Device?run' }, { kind: 'check', id: 'Device' }])
  assert.deepEqual(['needs', 'board', 'landings', 'home'].map(path => at(path)), ['needs', 'board', 'landings', 'home'].map(place => ({ kind: 'list', place })))
  assert.deepEqual(['plan', 'runner', 'account', 'ticket/t%2D1', 'orchestrator'].map(path => at(path)), [{ kind: 'plan' }, { kind: 'runner' }, { kind: 'account' }, { kind: 'ticket', id: 't-1' }, { kind: 'chat' }])
  // The web export's own address has the same path, after its host.
  assert.deepEqual(linkTo('http://127.0.0.1:80/orchestrator?at=x', []), { workspace: null, thing: { kind: 'chat' } })
  // None names anything else, so the app stays where it is.
  const looks = ['?tab=terminal', '?from=x&tab=changes', '?tab=landing', '?tab=', ''].map(query => linkTo(`farcooler-spike://ticket/t-1${query}`, checks).look)
  assert.deepEqual(looks, [{ part: 'terminal' }, { part: 'changes' }, undefined, undefined, undefined])
  for (const url of [null, '', 'farcooler-spike://', 'farcooler-spike://elsewhere', 'farcooler-spike://needs/n1', 'farcooler-spike://ticket', 'farcooler-spike://ticket/a/b', 'orchestrator']) assert.equal(linkTo(url, checks), null, String(url))
})

test("the test setup is never bundled into the real app's native project", () => {
  const project = (name, file, text) => {
    const dir = join(scratch, name)
    mkdirSync(join(dir, file, '..'), { recursive: true })
    writeFileSync(join(dir, file), text)
    return dir
  }
  for (const [platform, file, line] of [['android', 'android/app/build.gradle', id => `applicationId '${id}'`], ['ios', 'ios/FarCooler.xcodeproj/project.pbxproj', id => `PRODUCT_BUNDLE_IDENTIFIER = "${id}";`]]) {
    assert.throws(() => checkPrebuilt(project(`real-${platform}`, file, line(platform === 'android' ? 'com.farcooler.android.canary' : 'com.farcooler.ios.canary')), platform), /prebuilt as the real app/)
    checkPrebuilt(project(`test-${platform}`, file, line(PACKAGE)), platform)
    checkPrebuilt(join(scratch, 'none'), platform)
  }
})
