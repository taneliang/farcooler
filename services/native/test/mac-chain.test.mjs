// Who gets a key and a dropped file on a Mac (ov-2323): the app's own Keys.swift and MacHand.swift, run on a stand-in for
// UIKit that does what the Mac runs 53085987046 and 53101244585 showed (mac-chain/UIKit.swift). There the system's own tab bar had ⌃⌘↓
// and ⌃⌘↑ before the app, whatever it did, so the app's are others (ov-2328); and a file let go over a row of the chat was taken by nothing.

import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { appKeys } from '@farcooler/glacier-core/select/keys'
import { plain } from './mac-chain/plain.mjs'

// On a Mac the stand-in's names are Apple's own.
const swiftc = process.platform === 'linux' && process.env.FC_SWIFTC
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-chain-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

const WORDS = { needs: 'Needs you', board: 'Board', landings: 'Landings', home: 'Home', plan: 'Plan' }
const STATE = { palette: false, workspaces: [{ id: 'a', label: 'alpha' }, { id: 'b', label: 'beta' }], workspace: 'a', canBack: true, canClose: true, list: true, box: false, onMac: true }

test('the app\'s keys are none that the system has, and a file is taken anywhere on the chat', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler on Linux', timeout: 120_000 }, () => {
  for (const name of ['Keys.swift', 'MacHand.swift', 'TakenFiles.swift']) writeFileSync(join(scratch, name), 'import Foundation\n' + plain(name, true))
  const program = join(scratch, 'chain'), file = join(scratch, 'dropped.txt')
  writeFileSync(file, 'words')
  execFileSync(swiftc, ['-swift-version', '5', '-suppress-warnings', '-module-name', 'chain', '-o', program, join(scratch, 'Keys.swift'), join(scratch, 'MacHand.swift'), join(scratch, 'TakenFiles.swift'), join(import.meta.dirname, 'mac-chain/UIKit.swift'), join(import.meta.dirname, 'mac-chain/main.swift')], { stdio: 'inherit' })
  let asked = ''
  const run = state => {
    const done = spawnSync(program, [JSON.stringify(appKeys({ ...STATE, ...state }, WORDS)), file], { encoding: 'utf8' })
    assert.equal(done.status, 0, done.stderr)
    asked = done.stderr
    return Object.fromEntries(done.stdout.trim().split('\n').map(line => { const at = line.indexOf(': '); return [line.slice(0, at), line.slice(at + 2).trim()] }))
  }
  assert.deepEqual(run({}), {
    next: 'workspace:next', previous: 'workspace:previous', 'next, reading': 'workspace:next', 'next, writing': 'workspace:next',
    'down and up of the tab bar': 'the system’s own the system’s own',
    back: 'back', 'escape, reading': 'close', 'down, reading': 'down',
    'copy, reading': 'the system’s own', 'down, writing': 'nothing',
    sidebar: 'hidden, Show Sidebar then shown, Hide Sidebar', 'no sidebar': 'none, Show Sidebar',
    'file on a row': 'taken by the window dropped.txt', 'file on read-only words': 'taken by the window dropped.txt', 'file on between rows': 'taken by the window dropped.txt',
    'file on the box': 'taken  dropped.txt', 'words on a row': 'taken by the window', 'words on the box': 'the words',
    'a click on a row': 'true', 'a click on the box': 'true', 'swipe over what scrolls': 'false', 'a press that says no event on words': 'true',
    'types that come with the drop': 'copy marked dropped.txt', 'and are words': 'copy marked nothing', 'no items': 'copy marked nothing',
    'a picture with no name': 'copy marked', 'words known from the start': 'copy marked nothing', 'a link': 'copy marked nothing',
    'a file by its content\'s type alone': 'copy marked dropped.txt',
    'held over': 'plain marked marked plain', "windows' interactions": '1', 'file where none is taken': 'nothing took it',
  })
  // A run that fails says which views were asked (ov-2352).
  assert.match(asked, /^fc-drop: the window, sessionDidUpdate, over UIView < MacHand < UIWindow\+drop: a chat's; 1 items \[public\.file-url\] named$/m)
  assert.match(asked, /^fc-drop: the window asked whether it can take it: true; 1 items \[\]$/m)
  assert.match(asked, /^fc-drop: the window, performDrop, over .*: a chat's; 1 items \[public\.file-url\] named$/m)
  assert.match(asked, /^fc-drop: the window asked whether it can take it: true; 0 items $/m)
  assert.match(asked, /^fc-drop: UITextView asked of a held file$/m)
  // With one workspace there is none to go to, and what can't be done does nothing.
  const one = run({ workspaces: [{ id: 'a', label: 'alpha' }], canBack: false })
  assert.deepEqual([one.next, one.back], ['nothing', 'nothing'])
})

test('the sidebar\'s key is Workspaces\' while it is beside the chat, whichever column is told last, and else the tabs\'', { skip: !swiftc && 'FC_SWIFTC names no Swift compiler on Linux', timeout: 120_000 }, () => {
  const build = (name, change = text => text) => {
    const out = mkdtempSync(join(scratch, 'front-'))
    // SplitSeat, after it, asks for the library's own methods by name, which only Apple's runtime can.
    writeFileSync(join(out, 'SplitColumn.swift'), 'import Foundation\n' + change(plain('SplitColumn.swift').split('/// Beside a split view in the same box')[0]))
    writeFileSync(join(out, 'MacSidebar.swift'), 'import Foundation\n' + plain('MacSidebar.swift'))
    execFileSync(swiftc, ['-swift-version', '5', '-suppress-warnings', '-module-name', 'front', '-o', join(out, name), ...['SplitColumn.swift', 'MacSidebar.swift'].map(file => join(out, file)), ...['UIKit.swift', 'main.swift'].map(file => join(import.meta.dirname, 'mac-front', file))], { stdio: 'inherit' })
    return Object.fromEntries(execFileSync(join(out, name), { encoding: 'utf8' }).trim().split('\n').map(line => line.split(': ')))
  }
  const good = { opened: 'Workspaces', 'one column': 'the tabs’ sidebar', 'two again': 'Workspaces', 'the chat’s column alone told': 'Workspaces', 'the chat over the lists': 'the tabs’ sidebar', 'beside again': 'Workspaces', 'a tab’s list told': 'Workspaces' }
  assert.deepEqual(build('now'), good)
  // As it was, with the second column saying no for itself: the check has to see that, or it shows nothing.
  const was = build('was', text => text.replace('give(keys, to:', 'give(keys ?? false, to:'))
  assert.deepEqual([was.opened, was['two again'], was['the chat’s column alone told']], Array(3).fill('the tabs’ sidebar'))
})

test('the next and the previous workspace can be asked for whenever there is more than one, whatever is on show', () => {
  for (const list of [false, true]) for (const box of [false, true]) for (const canClose of [false, true]) for (const count of [1, 2, 12]) {
    const keys = appKeys({ ...STATE, list, box, canClose, workspaces: Array.from({ length: count }, (_, i) => ({ id: `w${i}`, label: `${i}` })), workspace: 'w0' }, WORDS)
    assert.deepEqual(keys.filter(key => /:(next|previous)$/.test(key.id)).map(key => key.enabled), [count > 1, count > 1])
  }
})
