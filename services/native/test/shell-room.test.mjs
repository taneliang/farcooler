// Switching tabs never shifts the columns (ov-2256), with no device: the app's shell, fed what a tab says the bars leave
// of it. On iOS each tab coming on show measures anew, and that is first laid out with no insets at all
// (react-native-screens' RNSSafeAreaViewShadowNode), so it says the whole tab, then what is right.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { appLayoutOf, besideOf, columnsOf, NAV_WIDTH } from '../../glacier-core/src/select/layout.ts'
import { load } from './load.mjs'

/// An open iPhone Duo on its side: the system's column at the right, the home indicator under it, and turned half round.
const SIDE = { width: 951, height: 669, insets: { top: 0, right: 84, bottom: 21, left: 0 } }
const OVER = { ...SIDE, insets: { ...SIDE.insets, right: 0, left: 84 } }
const whole = { x: 0, y: 0, width: 951, height: 669 }
/// What the bars leave of them: more is kept than the window's own insets, so it isn't what the shell reckons. With the
/// column at the left, the columns start after it, which is what the whole window said would move (`SIDE`'s start at 0).
const right = { x: 0, y: 0, width: 867, height: 600 }
const turned = { ...right, x: 84 }

/// The shell drawn on `OS`, with React's three hooks that it has. `feed` is a tab saying its room.
function shell(OS, window) {
  const kept = []
  let at = 0, changed = false
  const memo = (make, deps) => {
    const i = at++
    if (!kept[i] || deps.some((dep, n) => !Object.is(dep, kept[i].deps[n]))) kept[i] = { deps, value: make() }
    return kept[i].value
  }
  const { Shell } = load('src/wiring/shell.tsx', {
    react: {
      useState: first => {
        const i = at++
        kept[i] ??= { value: typeof first === 'function' ? first() : first }
        return [kept[i].value, next => { const now = typeof next === 'function' ? next(kept[i].value) : next; changed ||= now !== kept[i].value; kept[i].value = now }]
      },
      useMemo: memo, useCallback: (made, deps) => memo(() => made, deps), useEffect: () => {},
    },
    'react-native': { Platform: { OS }, StyleSheet: { create: styles => styles }, View: 'View' },
    '@react-navigation/native': { NavigationContainer: 'NavigationContainer' },
    '@farcooler/glacier-core/select/layout': { columnsOf, NAV_WIDTH }, '@farcooler/glacier-core/select/navigation': { askable: () => null }, '../screens/keys-here': { keysHere: { boxes: new Map() } }, './beside': { showBeside() {} }, './key-actions': { CHAT_BOX: 'pane' }, './settled': { SETTLE: 0 }, '../../modules/fc-device': { FcDevice: {} }, '../../modules/fc-device/mac-hand': { MacHand: null }, '../mac/hands': { Doors: { Provider: 'Doors' } }, '../shared/hand': { Hands: { Provider: 'Hands' } },
    '../screens/motion': { useStill: () => false }, '../shared/shows': { PaneShows: { Provider: 'PaneShows' } }, '../shared/theme': { useTheme: () => ({}) },
    '../screens/Spaces': { useNamed: () => false }, './chat': { Chat: 'Chat' }, './columns': { ColumnsHere: { Provider: 'ColumnsHere' }, Foot: { Provider: 'Foot' } }, './nav': { Nav: 'Nav' },
    './slide': { Lift: { Provider: 'Lift' }, useSlide: () => ({}) }, './still-words': { Still: 'Still', StillWork: 'StillWork', useStillWords: () => ({}), useStillWork: () => ({}) }, '../screens/split': { SPLIT: false }, './strip': { ACCESSORY: true, DrawnStrip: 'DrawnStrip' }, './tab-navigator': { SYSTEM_BAR: true }, './tabs': { AppTabs: 'AppTabs' },
  })
  const find = (node, type) => Array.isArray(node) ? node.map(each => find(each, type)).find(Boolean) : node?.props && (node.type === type ? node : find(node.props.children, type))
  let now = window, drawn
  const draw = () => {
    do {
      at = 0; changed = false
      const frame = { fold: null, layout: { list: 320, nav: 'tabs' }, edges: { left: 0, right: 0, bottom: 0 }, beside: null, fits: false, onNav() {}, ...now }
      drawn = Shell({ app: { connection: {}, frame, loaded: { words: { screens: {} } }, workspace: 'w', place: {} }, colors: {}, pages: {} })
    } while (changed)
  }
  draw()
  return {
    columns: () => find(drawn, 'ColumnsHere').props.value,
    chat: () => find(drawn, 'Chat').props.insets,
    drawn: () => ({ chat: find(drawn, 'Chat').props, foot: find(drawn, 'Foot').props.value, work: find(drawn, 'StillWork').props.children.props.children.props.style }),
    feed: room => { find(drawn, 'AppTabs').props.onFree(room); draw() },
    turn: next => { now = next; draw() },
  }
}

test('a tab coming on show says the whole window first, and the columns are laid out one way only', () => {
  for (const [window, left] of [[SIDE, right], [OVER, turned]]) {
    const app = shell('ios', window)
    app.feed(left)
    const rest = app.columns(), chat = app.chat()
    for (const room of [whole, left, whole, left]) {
      app.feed(room)
      assert.deepEqual(app.columns(), rest, `after a tab said ${JSON.stringify(room)}`)
      assert.equal(app.chat(), chat)
    }
  }
})

test('before any tab has said what is right, the whole window is not used', () => {
  const app = shell('ios', OVER)
  const reckoned = app.columns()
  app.feed(whole)
  assert.deepEqual(app.columns(), reckoned)
  assert.equal(reckoned.left, 84)
})

test('a half turn moves the window\'s insets, whichever of the two is heard first', () => {
  for (const insetsFirst of [true, false]) {
    const app = shell('ios', SIDE)
    app.feed(right)
    if (insetsFirst) app.turn(OVER)
    app.feed(turned)
    app.turn(OVER)
    assert.equal(app.columns().left, 84)
  }
})

test('Android\'s tab has left the system\'s edges before it measures, so what it says is used', () => {
  const app = shell('android', { ...SIDE, insets: { top: 24, right: 0, bottom: 21, left: 0 } })
  const reckoned = app.columns()
  app.feed({ x: 0, y: 0, width: 600, height: 669 })
  assert.notDeepEqual(app.columns(), reckoned)
})

test('with a column of its own the chat ends the window, and the list and the item have the rest, with no strip', () => {
  const insets = { top: 24, right: 0, bottom: 20, left: 0 }, { layout, chat } = besideOf(appLayoutOf(1376, 1032, insets), 1376, insets)
  const window = { width: 1376, height: 1032, insets, layout, fits: true }
  const beside = shell('android', { ...window, beside: chat }), hidden = shell('android', { ...window, beside: null })
  assert.deepEqual([beside.drawn().chat.width, beside.drawn().chat.beside, beside.drawn().chat.shows], [chat, true, true])
  // The same list, and what was opened ends where the chat starts.
  assert.equal(beside.columns().list, hidden.columns().list)
  assert.equal(beside.drawn().work.at(-1).marginRight, chat)
  assert.equal(hidden.drawn().work.at(-1).marginRight, 0)
  assert.equal(beside.drawn().foot, null)
  assert.ok(hidden.drawn().foot)
  assert.ok(hidden.drawn().chat.onBeside && !shell('android', { ...window, beside: null, fits: false }).drawn().chat.onBeside)
})
