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

import { getStateFromPath } from '@react-navigation/core'
import { expoExport, updateArgs } from '../scripts/one-export.mjs'
import { isOrchestrator, linkPaths } from '../src/links.ts'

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
  const real = ['farcooler-spike', 'dev.farcooler.spike', 'com.farcooler.ios.canary']
  assert.deepEqual(await Promise.all([config(), config('0'), config('1')]), [real, real, [SCHEME, PACKAGE, PACKAGE]])
  assert.deepEqual([{}, { FC_TEST_BUILD: '' }, { FC_TEST_BUILD: 'true' }, { FC_TEST_BUILD: '1' }].map(on), [false, false, false, true])
  // The JavaScript's own copy of the scheme.
  assert.ok(readFileSync(join(app, 'src/test-setup/on.tsx'), 'utf8').includes(`scheme: '${SCHEME}'`))
})

test('a link to a check names no screen in a normal build', () => {
  const at = (path, checks) => getStateFromPath(path, { screens: linkPaths(checks) })
  for (const path of ['device?run=1', 'device', 'core?run=1', 'lock?run=1']) assert.equal(at(path, []), undefined, path)
  /// The pages a link opens, down from its tab.
  const pages = (path, checks = []) => { const out = []; for (let state = at(path, checks); state; state = state.routes.at(-1).state) out.push(state.routes.map(route => route.name)); return out }
  // Each opens on its tab, with the tab's first page under it for Back (ov-2091).
  assert.deepEqual(['needs', 'board', 'ticket/t-1', 'landings', 'home', 'plan', 'runner', 'account'].map(path => pages(path)), [
    [['NeedsTab'], ['Needs']], [['BoardTab'], ['Board']], [['BoardTab'], ['Board', 'Ticket']], [['LandingsTab'], ['Landings']],
    [['HomeTab'], ['Home']], [['HomeTab'], ['Home', 'Plan']], [['HomeTab'], ['Home', 'Runner']], [['HomeTab'], ['Home', 'Account']],
  ])
  // With no page named the app opens where it does by itself: the orchestrator, or Needs you beside it.
  assert.equal(at('', []), undefined)
  // The orchestrator is the frame's pane, not a screen (ov-2025): the app opens it itself.
  assert.equal(at('orchestrator', []), undefined)
  for (const url of ['farcooler-spike://orchestrator', 'http://127.0.0.1:80/orchestrator?at=x']) assert.equal(isOrchestrator(url), true, url)
  for (const url of [null, 'farcooler-spike://needs', 'farcooler-spike://runner?at=http://a/orchestrator']) assert.equal(isOrchestrator(url), false, String(url))
  assert.deepEqual(at('device?run=1', [{ name: 'Device', path: 'device' }]).routes.at(-1).state.routes.at(-1).params, { run: '1' })
})

test("the test setup is never bundled into the real app's native project", () => {
  const project = (name, file, text) => {
    const dir = join(scratch, name)
    mkdirSync(join(dir, file, '..'), { recursive: true })
    writeFileSync(join(dir, file), text)
    return dir
  }
  for (const [platform, file, line] of [['android', 'android/app/build.gradle', id => `applicationId '${id}'`], ['ios', 'ios/FarCooler.xcodeproj/project.pbxproj', id => `PRODUCT_BUNDLE_IDENTIFIER = "${id}";`]]) {
    assert.throws(() => checkPrebuilt(project(`real-${platform}`, file, line('dev.farcooler.spike')), platform), /prebuilt as the real app/)
    checkPrebuilt(project(`test-${platform}`, file, line(PACKAGE)), platform)
    checkPrebuilt(join(scratch, 'none'), platform)
  }
})
