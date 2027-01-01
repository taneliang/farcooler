// Who gets a key and a dropped file on a Mac (ov-2323): the app's own Keys.swift and MacHand.swift, run on a stand-in for
// UIKit that does what the Mac run 53085987046 showed (mac-chain/UIKit.swift). There the system's own tab bar took ⌃⌘↓, Escape
// on read-only words never came to the app, and a file let go over a row of the chat was taken by nothing.
//
// What puts the commands on UIKit's classes (KeysAhead.swift) needs Apple's runtime, so the stand-in has them there by itself.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'

import { appKeys } from '@farcooler/glacier-core/select/keys'

const app = resolve(import.meta.dirname, '..')
// On a Mac the stand-in's names are Apple's own.
const swiftc = process.platform === 'linux' && process.env.FC_SWIFTC
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-chain-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

/// The Mac's lines of a file, with what only Apple's compiler knows said in Swift's own words.
function plain(name) {
  const open = []
  return readFileSync(join(app, 'modules/fc-device/ios', name), 'utf8').split('\n').filter(line => {
    const [, word, what] = /^\s*#(if|else|endif)\b\s*(\S*)/.exec(line) ?? []
    if (word === 'if') open.push(/^(targetEnvironment\(macCatalyst\)|os\(iOS\))$/.test(what))
    else if (word === 'else') open.push(!open.pop())
    else if (word === 'endif') open.pop()
    return !word && open.every(Boolean) && !/^import (?!Foundation)/.test(line)
  }).join('\n').replaceAll('@objc ', '').replaceAll(/#selector\(([\w.]+(?:\(\w*:?\))?)\)/g, '"$1"').replaceAll('if #available(iOS 16.0, *) ', 'do ').replaceAll('public ', '').replaceAll('textDroppableView?(', 'textDroppableView(')
}

const WORDS = { needs: 'Needs you', board: 'Board', landings: 'Landings', home: 'Home', plan: 'Plan' }
const STATE = { palette: false, workspaces: [{ id: 'a', label: 'alpha' }, { id: 'b', label: 'beta' }], workspace: 'a', canBack: true, canClose: true, list: true, box: false, onMac: true }

test('the app\'s keys come before the system\'s, and a file is taken anywhere on the chat', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler on Linux', timeout: 120_000 }, () => {
  for (const name of ['Keys.swift', 'MacHand.swift']) writeFileSync(join(scratch, name), 'import Foundation\n' + plain(name))
  const program = join(scratch, 'chain'), file = join(scratch, 'dropped.txt')
  writeFileSync(file, 'words')
  execFileSync(swiftc, ['-swift-version', '5', '-suppress-warnings', '-module-name', 'chain', '-o', program, join(scratch, 'Keys.swift'), join(scratch, 'MacHand.swift'), join(import.meta.dirname, 'mac-chain/UIKit.swift'), join(import.meta.dirname, 'mac-chain/main.swift')], { stdio: 'inherit' })
  const run = state => Object.fromEntries(execFileSync(program, [JSON.stringify(appKeys({ ...STATE, ...state }, WORDS)), file], { encoding: 'utf8' }).trim().split('\n').map(line => { const at = line.indexOf(': '); return [line.slice(0, at), line.slice(at + 2).trim()] }))
  assert.deepEqual(run({}), {
    next: 'workspace:next', previous: 'workspace:previous', 'next, reading': 'workspace:next',
    back: 'back', 'escape, reading': 'close', 'down, reading': 'down',
    'copy, reading': 'the system’s own', 'down, writing': 'the system’s own', 'another of the tab bar’s': 'the system’s own',
    'file on a row': 'taken dropped.txt', 'file on read-only words': 'taken dropped.txt', 'file on between rows': 'taken dropped.txt',
    'file on the box': 'taken  dropped.txt', 'words on a row': 'refused', 'words on the box': 'the words',
    'a click on a row': 'true', 'a click on the box': 'true', 'asked with no event': 'true', 'file where none is taken': 'nothing took it',
  })
  // With one workspace there is none to go to, and what can't be done is left to whoever has it.
  const one = run({ workspaces: [{ id: 'a', label: 'alpha' }], canBack: false })
  assert.deepEqual([one.next, one.back], ['the system’s own', 'the system’s own'])
})

/// KeysAhead.swift finds them by name as the app runs, and one renamed would be passed over with nothing said.
test('the libraries still have the classes the keys are put on', () => {
  const named = /static let classes = \[(.*)\]/.exec(readFileSync(join(app, 'modules/fc-device/ios/KeysAhead.swift'), 'utf8'))[1].split(', ').map(name => name.slice(1, -1))
  const files = { RNSTabBarController: 'react-native-screens/ios/tabs/host/RNSTabBarController.mm', RNSNavigationController: 'react-native-screens/ios/RNSScreenStack.mm', RCTUITextView: 'react-native/Libraries/Text/TextInput/Multiline/RCTUITextView.mm' }
  assert.deepEqual(named, Object.keys(files))
  for (const [name, file] of Object.entries(files)) assert.match(readFileSync(join(app, 'node_modules', file), 'utf8'), new RegExp(`^@implementation ${name}\\b`, 'm'))
})

test('the next and the previous workspace can be asked for whenever there is more than one, whatever is on show', () => {
  for (const list of [false, true]) for (const box of [false, true]) for (const canClose of [false, true]) for (const count of [1, 2, 12]) {
    const keys = appKeys({ ...STATE, list, box, canClose, workspaces: Array.from({ length: count }, (_, i) => ({ id: `w${i}`, label: `${i}` })), workspace: 'w0' }, WORDS)
    assert.deepEqual(keys.filter(key => /:(next|previous)$/.test(key.id)).map(key => key.enabled), [count > 1, count > 1])
  }
})
