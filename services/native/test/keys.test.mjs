// The app's keyboard (ov-2262): which key commands there are, what each does, and the lines the prebuild adds for UIKit
// to ask. The system's side (modules/fc-device/ios/Keys.swift) is Swift: only a Mac or iOS build compiles it.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { test } from 'node:test'

import { appKeys, keyLabel, Keymap, paletteMatch, stepRow, terminalGets } from '@farcooler/glacier-core/select/keys'
import { back, launch, openIn, shown, tapRow, tapTab, toWork } from '@farcooler/glacier-core/select/navigation'
import { act, CHAT_BOX, keyState } from '../src/wiring/key-actions.ts'
import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..')
const { paletteSlots } = load('src/screens/palette-slot.tsx', { react: {} })
const require = createRequire(import.meta.url)
const WORDS = { needs: 'Needs you', board: 'Board', landings: 'Landings', home: 'Home', plan: 'Plan' }
const STATE = {
  palette: false, workspaces: [{ id: 'a', label: 'alpha' }, { id: 'b', label: 'beta' }], workspace: 'a',
  canBack: true, canClose: true, list: true, box: false, onMac: true,
}
const keysIn = state => appKeys({ ...STATE, ...state }, WORDS)
const press = key => keyLabel(key)
const by = state => Object.fromEntries(keysIn(state).filter(key => key.enabled).map(key => [press(key), key.id]))

test('the keys of docs/mac-app.md, by what is on show', () => {
  const keys = by({})
  for (const [chord, id] of [
    ['⌘K', 'palette'], ['⌘J', 'chat'], ['⌘O', 'workspaces'], ['⌘[', 'back'], ['⌘F', 'find'], ['⌘,', 'settings'], ['⌘2', 'workspace:b'],
    ['⌃⌘1', 'go:needs'], ['⌃⌘2', 'go:board'], ['⌃⌘3', 'go:landings'], ['⌃⌘4', 'go:home'], ['⌃⌘5', 'go:plan'],
    ['⌃⌘]', 'workspace:next'], ['⌃⌘[', 'workspace:previous'],
    ['↑', 'up'], ['↓', 'down'], ['↩', 'open'], ['esc', 'close'],
  ]) assert.equal(keys[chord], id, chord)
  // The system's tab bar has these two, and gets them first (run 53101244585).
  for (const chord of ['⌃⌘↓', '⌃⌘↑']) assert.equal(keys[chord], undefined, chord)
})

test('no two commands have the same keys, in any state', () => {
  for (const palette of [false, true]) for (const list of [false, true]) for (const box of [false, true]) for (const onMac of [false, true]) {
    const said = keysIn({ palette, list, box, onMac }).map(press)
    assert.equal(new Set(said).size, said.length, said.join(' '))
  }
})

test('Return sends from a box on a Mac alone, and arrows leave a box its own', () => {
  assert.equal(by({ box: true })['↩'], 'send')
  assert.equal(by({ box: true, onMac: false })['↩'], undefined)
  assert.equal(by({ box: true })['↑'], undefined)
  // Shift-Return is no command anywhere: the box makes a line of it.
  assert.ok(!keysIn({ box: true }).some(key => key.input === 'return' && key.mods.includes('shift')))
})

test('a terminal is given every key but those with ⌘, and the chords are the web\'s', () => {
  for (const key of keysIn({})) assert.equal(terminalGets(key), !key.mods.includes('cmd'))
  const web = new Keymap(true)
  for (const [id, does] of [['palette', 'palette'], ['chat', 'composer'], ['back', 'back'], ['settings', 'settings'], ['workspaces', 'workspace']]) {
    const key = keysIn({}).find(each => each.id === id)
    assert.equal(web.handle({ key: key.input, metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, timeStamp: 0 }, 'page').do, does)
  }
})

test('the palette finds by every word, and arrows step over what cannot be chosen', () => {
  assert.deepEqual(paletteMatch([{ label: 'Open Workspace…' }, { label: 'Board' }], 'work OPEN'), [{ label: 'Open Workspace…' }])
  const rows = ['head', 'a', 'head', 'b'], chooses = row => row !== 'head'
  assert.equal(stepRow(rows, -1, 1, chooses), 1)
  assert.equal(stepRow(rows, 1, 1, chooses), 3)
  assert.equal(stepRow(rows, 1, -1, chooses), 1)
})

/// What `act` asks of the app, in order.
function asked(id, over = {}) {
  const said = []
  const note = name => (...args) => { said.push([name, ...args].join(' ')) }
  const names = ['work', 'down', 'toChat', 'back', 'close', 'tab', 'page', 'closeSheet', 'closeTops', 'show', 'showBeside', 'used', 'focusChat', 'focusSearch']
  act(id, {
    here: { list: null, box: null, top: null }, chat: false, over: false, place: 'needs', columns: true, opened: null, openIn: () => false, sheet: false, workspaces: ['a', 'b'], workspace: 'a',
    palette: { open: false, show: note('palette.show'), close: note('palette.close'), step: note('palette.step'), run: note('palette.run') },
    ...Object.fromEntries(names.map(name => [name, note(name)])),
    ...over,
  })
  return said
}

test('⌘J goes to the chat\'s box, and pressed there goes back', () => {
  assert.deepEqual(asked('chat'), ['toChat', 'focusChat'])
  let blurred = false
  const box = { testID: CHAT_BOX, blur: () => { blurred = true } }
  assert.deepEqual(asked('chat', { chat: true, over: true, here: { list: null, box, top: null } }), ['down'])
  assert.ok(blurred)
})

test('⌘J goes between the chat beside the lists and the page, and ⇧⌘J hides it or shows it, where there is room', () => {
  const box = { testID: CHAT_BOX, blur() {} }
  assert.deepEqual(asked('chat', { beside: true }), ['toChat', 'focusChat'])
  // Both are on show: the keys leave the box, and nothing moves. The work is what was used last.
  assert.deepEqual(asked('chat', { beside: true, here: { list: null, box, top: null } }), ['used false'])
  // So it is at the list a key asks for, which may be the one on show already.
  assert.deepEqual(asked('find', { beside: true, place: 'board' }), ['used false', 'focusSearch'])
  assert.deepEqual(asked('go:board', { beside: true }), ['used false', 'tab board'])
  assert.deepEqual(asked('beside', { beside: true }), ['showBeside false'])
  assert.deepEqual(asked('beside', { beside: false }), ['showBeside true'])
  assert.deepEqual(asked('beside', { beside: null }), [])
  for (const [beside, title, enabled] of [[true, 'Hide Chat Beside', true], [false, 'Show Chat Beside', true], [null, 'Show Chat Beside', false]]) {
    const key = keysIn({ beside }).find(({ id }) => id === 'beside')
    assert.deepEqual([press(key), key.title, key.enabled], ['⇧⌘J', title, enabled])
  }
  assert.equal(new Keymap(true).handle({ key: 'J', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false, timeStamp: 0 }, 'page').do, 'pane')
})

test('hidden by its button or its key, the chat is off the window though it was used last, and its box has no keys', () => {
  const said = [], box = { blur: () => said.push('blur') }
  const { showBeside } = load('src/wiring/beside.ts', { '../screens/keys-here': { keysHere: { boxes: new Map([[CHAT_BOX, box]]) } }, './key-actions': { CHAT_BOX } })
  const app = { frame: { onBeside: on => said.push(`beside ${on}`) }, place: { used: chat => said.push(`used ${chat}`) } }
  showBeside(app, false)
  assert.deepEqual(said.splice(0), ['used false', 'blur', 'beside false'])
  showBeside(app, true)
  assert.deepEqual(said, ['beside true'])
})

test('Escape closes what is on top, one thing at a time', () => {
  assert.deepEqual(asked('close', { sheet: true, over: true }), ['closeSheet'])
  assert.deepEqual(asked('close', { over: true }), ['down'])
  // What is open in the list, and never the list itself.
  assert.deepEqual(asked('close'), ['close'])
})

test('a picture or a sheet in a Modal is closed first, and nothing under it is', () => {
  let closed = 0
  const here = { list: null, box: null, top: () => { closed++ } }
  for (const id of ['close', 'back']) assert.deepEqual(asked(id, { here, sheet: true, over: true }), [])
  assert.equal(closed, 2)
})

test('a command that goes somewhere first closes the picture and the sheet over the page', () => {
  const here = { list: null, box: null, top: () => {} }
  assert.deepEqual(asked('go:board', { here, sheet: true }), ['closeTops', 'closeSheet', 'tab board'])
  assert.deepEqual(asked('workspace:b', { sheet: true }), ['closeSheet', 'show b'])
  assert.deepEqual(asked('chat', { here }), ['closeTops', 'toChat', 'focusChat'])
  assert.deepEqual(asked('workspaces', { here, sheet: true }), ['palette.show workspaces'])
})

test('over a sheet or a picture the palette still opens, and is drawn in the newest of them', () => {
  for (const covered of [{ sheet: true }, { here: { list: null, box: null, top: () => {} } }]) {
    assert.deepEqual(asked('palette', covered), ['palette.show all'])
    assert.deepEqual(asked('workspaces', covered), ['palette.show workspaces'])
  }
  const sheet = {}, picture = {}
  const where = () => [null, sheet, picture].map(slot => paletteSlots.read(slot))
  paletteSlots.draw('palette')
  assert.deepEqual(where(), ['palette', null, null])
  const sheetGone = paletteSlots.add(sheet)
  assert.deepEqual(where(), [null, 'palette', null])
  const pictureGone = paletteSlots.add(picture)
  assert.deepEqual(where(), [null, null, 'palette'])
  pictureGone()
  assert.deepEqual(where(), [null, 'palette', null])
  sheetGone()
  assert.deepEqual(where(), ['palette', null, null])
  paletteSlots.draw(null)
})

test('behind a sheet or a Modal the list has no keys, and Escape still closes', () => {
  const state = { here: { list: {}, box: null, top: null, searching: false }, chat: false, over: false, columns: true, sheet: false, open: false, up: false }
  assert.deepEqual(keyState(state), { canBack: false, canClose: false, list: true, box: false })
  for (const covered of [{ sheet: true }, { here: { ...state.here, top: () => {} } }]) {
    assert.deepEqual(keyState({ ...state, ...covered }), { canBack: true, canClose: true, list: false, box: false })
  }
})

test('Escape closes a ticket beside its list, but in the search field it is the field\'s own', () => {
  const state = { here: { list: {}, box: null, top: null, searching: false }, chat: false, over: false, columns: true, sheet: false, open: true, up: true }
  assert.equal(keyState(state).canClose, true)
  assert.equal(keyState({ ...state, here: { ...state.here, searching: true } }).canClose, false)
})

test('the lists, the workspaces and the search', () => {
  assert.deepEqual(asked('go:board'), ['tab board'])
  // A tab pressed again would close what is open in it.
  assert.deepEqual(asked('go:needs'), [])
  assert.deepEqual(asked('workspace:previous'), ['show b'])
  assert.deepEqual(asked('workspace:b'), ['show b'])
  assert.deepEqual(asked('find'), ['tab board', 'focusSearch'])
})

test('in one column, a list\'s key and ⌘F close what is open over that list', () => {
  const one = (...open) => ({ columns: false, openIn: place => open.includes(place) })
  assert.deepEqual(asked('go:board', { place: 'board', ...one('board') }), ['back'])
  assert.deepEqual(asked('find', { place: 'board', ...one('board') }), ['back', 'focusSearch'])
  // Another list is shown as it was left; the search is in the list, so ⌘F closes what is over that too.
  assert.deepEqual(asked('go:board', one('board')), ['tab board'])
  assert.deepEqual(asked('find', one('board')), ['tab board', 'back', 'focusSearch'])
  // From the chat over the work, the chat goes first.
  assert.deepEqual(asked('go:needs', { chat: true, over: true, ...one('needs') }), ['down', 'back'])
  // Beside its list, it hides nothing.
  assert.deepEqual(asked('find', { place: 'board', openIn: () => true }), ['focusSearch'])
})

/// The same, with the app's own model under the keys.
test('with a ticket open over the Board in one column, ⌃⌘2 and ⌘F leave the Board on show', () => {
  for (const id of ['go:board', 'find']) {
    let nav = tapRow(toWork(launch({ workspaces: ['a'], last: 'a', columns: 1 })), { kind: 'need', id: 'n', ticket: null })
    nav = tapRow(tapTab(nav, 'board'), { kind: 'ticket', id: 't1' })
    assert.equal(shown(nav).columns[0].kind, 'page')
    asked(id, { place: 'board', columns: false, openIn: place => !!openIn(nav, place), back: () => { nav = back(nav) } })
    assert.deepEqual([shown(nav).columns[0].kind, shown(nav).columns[0].place], ['list', 'board'], id)
  }
})

test('with the palette open the keys are its', () => {
  const palette = said => ({ open: true, show() {}, close: () => said.push('close'), step: by => said.push(`step ${by}`), run: () => said.push('run') })
  const said = []
  for (const id of ['up', 'down', 'open', 'close', 'palette', 'go:board']) assert.deepEqual(asked(id, { palette: palette(said) }), [])
  assert.deepEqual(said, ['step -1', 'step 1', 'run', 'close', 'close'])
})

test('the prebuild adds the menu\'s questions to Expo\'s AppDelegate, once', () => {
  const template = execFileSync('tar', ['-xOzf', resolve(app, 'node_modules/expo/template.tgz'), 'package/ios/HelloWorld/AppDelegate.swift'], { encoding: 'utf8' })
  const { keys } = require('../keys-plugin.js')
  const made = keys(template)
  for (const line of ['internal import FcDevice', 'override func buildMenu', 'override func canPerformAction', 'override func validate', '@objc func fcKeyCommand']) assert.ok(made.includes(line), line)
  // Nothing of ours is asked for ahead of the system's own keys (ov-2328).
  assert.ok(!made.includes('keyCommands'))
  assert.equal(keys(made), made)
  assert.throws(() => keys('class Other {\n}\n'), /keys-plugin/)
})
