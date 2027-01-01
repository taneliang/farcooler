// The Mac's own Swift, compiled as far as its types for the Mac that the app asks for (ov-2285). Swift stops at a name that
// came later than that, where nothing asks for the newer one first, and only when it compiles for an Apple system: MacSidebar.swift had
// two such names, and passed on Linux as Linux.
//
// There is no Apple SDK on Linux, so Swift's own library is made anew for Mac Catalyst out of the text that comes with the compiler, and
// Apple's parts are the stand-ins in mac-swift/. It shows that each name is guarded, by the version the stand-in says. It can't show
// that Apple's has that name or type: native.yml's `mac` job does.
//
// Needs Linux's Swift compiler, named in FC_SWIFTC. A Mac has the real thing.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const app = resolve(import.meta.dirname, '..')
const swiftc = process.platform === 'linux' && process.env.FC_SWIFTC
const ios = name => join(app, 'modules/fc-device/ios', name)
const standIn = name => join(import.meta.dirname, 'mac-swift', `${name}.swift`)
const SOURCES = ['Keys.swift', 'MacSidebar.swift', 'MacUpdates.swift']
/// What the pod is built for.
const LEAST = /:ios => '([\d.]+)'/.exec(readFileSync(ios('FcDevice.podspec'), 'utf8'))[1]
const TARGET = `arm64-apple-ios${LEAST}-macabi`

/// Swift's own library as Mac Catalyst's, or why it can't be.
function library(out, run) {
  const from = join(JSON.parse(spawnSync(swiftc, ['-print-target-info'], { encoding: 'utf8' }).stdout).paths.runtimeResourcePath, 'linux')
  for (const name of ['Swift', '_Concurrency', 'SwiftOnoneSupport', '_StringProcessing']) {
    const text = join(from, `${name}.swiftmodule`, `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-unknown-linux-gnu.swiftinterface`)
    if (!existsSync(text)) return `this compiler comes without ${text}`
    mkdirSync(join(out, `${name}.swiftmodule`))
    writeFileSync(join(out, `${name}.swiftmodule/arm64-apple-ios-macabi.swiftinterface`), readFileSync(text, 'utf8')
      // Its names alone: what is in its functions is Linux's. Nor is it asked which Mac each of its own came with.
      .replace(/-target \S+/, `-target ${TARGET} -experimental-skip-all-function-bodies -disable-availability-checking`)
      .replace(/@backDeployed\([^)]*\)/g, ''))
  }
  writeFileSync(join(out, 'nothing.swift'), '')
  const made = run('-typecheck', join(out, 'nothing.swift'))
  return made.status === 0 ? null : `this compiler's library can't be made Mac Catalyst's: ${made.stderr.slice(0, 2000)}`
}

test('the Mac\'s own Swift asks for a newer Mac before it uses what came with one', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler on Linux', timeout: 300_000 }, t => {
  const out = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-mac-swift-'))
  try {
    const run = (...args) => spawnSync(swiftc, ['-frontend', '-target', TARGET, '-swift-version', '5', '-module-cache-path', join(out, 'cache'), '-I', out, ...args], { encoding: 'utf8' })
    const missing = library(out, run)
    if (missing) return t.skip(missing)
    for (const name of ['ObjectiveC', 'Foundation', 'UIKit', 'WebKit']) {
      const made = run('-emit-module', '-parse-as-library', '-module-name', name, '-o', join(out, `${name}.swiftmodule`), standIn(name))
      assert.equal(made.status, 0, `the stand-in for ${name}:\n${made.stderr}`)
    }
    const check = files => run('-typecheck', '-parse-as-library', '-module-name', 'FcDevice', ...files)
    const whole = check(SOURCES.map(ios))
    assert.equal(whole.status, 0, whole.stderr)

    // As it was, with nothing asked: the check has to say so, or it shows nothing.
    const bare = join(out, 'MacSidebar.swift')
    const text = readFileSync(ios('MacSidebar.swift'), 'utf8')
    writeFileSync(bare, text.replace('guard #available(macCatalyst 18.0, *) else { return nil }', '').replace('guard #available(macCatalyst 18.0, *), let', 'guard let'))
    const refused = check([ios('Keys.swift'), bare, ios('MacUpdates.swift')])
    assert.notEqual(refused.status, 0)
    for (const name of ['sidebar', 'isHidden']) assert.match(refused.stderr, new RegExp(`error: '${name}' is only available in Mac Catalyst 18\\.0 or newer`))
  } finally { rmSync(out, { recursive: true, force: true }) }
})
