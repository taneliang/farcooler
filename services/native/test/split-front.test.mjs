// Workspaces beside the chat in the system's split view (ov-2370, src/wiring/split-front.tsx), with no renderer and no UIKit: on which screens the
// system can hide Workspaces or bring it back, which column says so, and what is made of a column that UIKit moved by itself.

import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { WAYS } from '@farcooler/glacier-core/select/navigation'
import { load } from './load.mjs'

const ways = load('src/wiring/ways.ts', { '@farcooler/glacier-core/select/navigation': { WAYS } })
const SETTLE = 700
const all = (node, type) => Array.isArray(node) ? node.flatMap(each => all(each, type))
  : node?.props ? [...(node.type === type ? [node] : []), ...Object.values(node.props).flatMap(each => all(each, type))] : []

/// The columns drawn on `screen`, drawn again as UIKit says something, and what the app then does.
function front(screen, { columns = 2, across = false } = {}) {
  const kept = [], did = []
  let at = 0, changed = false, effects = []
  const slot = make => kept[at++] ??= make()
  const react = {
    useRef: current => slot(() => ({ current })), useMemo: make => (at++, make()), useCallback: made => (at++, made),
    useState: first => { const held = slot(() => ({ value: first })); return [held.value, next => { held.value = typeof next === 'function' ? next(held.value) : next; changed = true }] },
    useEffect: (run, deps) => { const held = slot(() => ({})); if (!held.deps || deps.some((dep, i) => dep !== held.deps[i])) effects.push(() => { held.undo?.(); held.deps = deps; held.undo = run() }) },
  }
  const { SplitFront } = load('src/wiring/split-front.tsx', {
    react, 'react-native': { StyleSheet: { create: of => of }, View: 'View' }, 'react-native-screens': { Screen: 'Screen', ScreenContainer: 'ScreenContainer' }, 'react-native-screens/experimental': { Split: { Host: 'Host', Column: 'Column' } },
    '@farcooler/glacier-core/select/layout': { columnsOf: () => ({ list: 300, gap: 0, stack: across ? { top: 400, gap: 0 } : null }) }, '../../modules/fc-device/split-column': { SplitColumn: 'SplitColumn', SplitSeat: 'SplitSeat' },
    './column-room': { ColumnRoom: 'ColumnRoom' }, './settled': { SETTLE }, './split': { metricsOf: () => ({}), WIDE: 300 }, './ways': ways,
  })
  const says = name => () => did.push(name), part = { insets: {}, width: 900 }
  const props = {
    app: { frame: { width: 900, height: 700, insets: { left: 0, right: 0 }, layout: { list: 300 }, fold: null }, place: { nav: { columns, at: 'w' }, screen, full: says('full'), toWorkspaces: says('toWorkspaces') } },
    front: ways.frontOf(screen, columns), parts: { list: part, chat: part }, seen: true, list: () => null, chat: () => null,
  }
  let drawn
  const draw = () => { do { at = 0; changed = false; drawn = SplitFront(props); all(drawn, 'Host')[0].props.ref.current = { hide: () => did.push('UIKit told to hide'), show: () => did.push('UIKit told to show') }; for (const effect of effects.splice(0)) effect() } while (changed) }
  draw()
  return {
    did, host: () => all(drawn, 'Host')[0].props, columns: () => all(drawn, 'SplitColumn').map(each => each.props),
    /// UIKit moves the first column: by the person's hand, or by itself.
    moves(hidden) { all(drawn, 'Host')[0].props.onDisplayModeWillChange({ nativeEvent: { nextDisplayMode: hidden ? 'secondaryOnly' : 'oneBesideSecondary' } }); draw(); mock.timers.tick(SETTLE) },
  }
}

test('the system can hide Workspaces only beside the chat, or bring it back there, and one column alone says so of the key', () => {
  for (const screen of Object.keys(WAYS)) for (const columns of [1, 2]) for (const across of [false, true]) {
    const drawn = front(screen, { columns, across }), can = columns === 2 && !across && ['both', 'full'].includes(screen), { presentsWithGesture, displayModeButtonVisibility } = drawn.host()
    assert.deepEqual([presentsWithGesture, displayModeButtonVisibility], [can, can ? 'always' : 'never'], `${screen}, ${columns}, ${across}`)
    const [first, second] = drawn.columns()
    assert.equal(first.keys, can, `${screen}, ${columns}, ${across}`)
    assert.ok(!('keys' in second), 'the second column would take the key from the first')
  }
})

test('what the person does with Workspaces beside the chat is the app\'s, and over the lists the chat stays', t => {
  mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => mock.timers.reset())
  for (const [screen, hidden, did] of [['both', true, 'full'], ['full', false, 'toWorkspaces'], ['over', false, 'UIKit told to hide']]) {
    const drawn = front(screen)
    drawn.moves(hidden)
    assert.deepEqual(drawn.did, [did], screen)
  }
})
