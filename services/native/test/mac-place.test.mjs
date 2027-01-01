// Where the Mac's window was (ov-2263): it writes nothing over its place before it has restored it, and comes back to
// the list, the page and the question it had. The app's own hook, with no renderer.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as navigation from '../../glacier-core/src/select/navigation.ts'
import { initialState, Store } from '../../glacier-core/src/store/store.ts'
import { linkTo } from '../src/links.ts'
import * as address from '../src/mac/address.ts'
import * as asking from '../src/wiring/asking.ts'
import * as known from '../src/wiring/known.ts'
import * as routes from '../src/wiring/routes.ts'
import * as tabNames from '../src/wiring/tab-names.ts'
import { load } from './load.mjs'

/// React's hooks, for one component: `draw` runs it, then its effects whose inputs changed, until nothing is set again.
function hooks() {
  const kept = []
  let at = 0, changed = false, effects = []
  const slot = make => { const i = at++; kept[i] ??= make(); return i }
  const same = (a, b) => a && b && a.length === b.length && a.every((dep, n) => Object.is(dep, b[n]))
  const memo = (make, deps) => {
    const i = slot(() => ({}))
    if (!same(kept[i].deps, deps)) kept[i] = { deps, value: make() }
    return kept[i].value
  }
  const effect = (run, deps) => {
    const i = slot(() => ({}))
    if (deps && same(kept[i].deps, deps)) return
    kept[i] = { deps, clean: kept[i].clean }
    effects.push(() => { kept[i].clean?.(); kept[i].clean = run() })
  }
  const react = {
    useState: first => {
      const i = slot(() => ({ value: typeof first === 'function' ? first() : first }))
      return [kept[i].value, next => { const now = typeof next === 'function' ? next(kept[i].value) : next; changed ||= now !== kept[i].value; kept[i].value = now }]
    },
    useRef: first => kept[slot(() => ({ current: first }))],
    useMemo: memo,
    useCallback: (made, deps) => memo(() => made, deps),
    useEffect: effect, useLayoutEffect: effect,
    useSyncExternalStore: (_, read) => read(),
  }
  return {
    react,
    draw(component) {
      let drawn
      do {
        at = 0; changed = false; effects = []
        drawn = component()
        for (const run of effects) run()
      } while (changed)
      return drawn
    },
  }
}

const turn = () => new Promise(done => setImmediate(done))

/// The window's `usePlace`, with what was written down.
function place({ had, first = 'link', written = [], container = { isReady: () => false } } = {}) {
  const react = hooks()
  const source = { workspaces: [{ id: 'main' }], status: { state: 'live' }, onStatus: () => () => {}, show() {}, name: async () => true }
  const { usePlace } = load('src/wiring/place.ts', {
    react: react.react,
    '@react-navigation/native': { useNavigationContainerRef: () => react.react.useState(() => container)[0], CommonActions: { reset: state => state } },
    'react-native': { Platform: { OS: 'ios' }, BackHandler: {}, Keyboard: { dismiss() {} }, Linking: { getInitialURL: async () => null, addEventListener: () => ({ remove() {} }) } },
    '@farcooler/glacier-core/select/navigation': navigation, '@farcooler/glacier-core/select/ticket': { pageOf: () => () => null },
    '../../modules/fc-device': { FcDevice: {} },
    '../fixture': { WORKSPACE: 'fixture' }, '../links': { linkTo }, '../mac/address': address, '../mac/is': { MAC: true },
    '../mac/kept': { readHad: () => ({ at: had }), keepHad: now => written.push(now.at) },
    '../runner/source': { addressOf: () => null }, '../test-setup': { testSetup: null },
    './asking': asking, './known': known, './routes': routes, './tab-names': tabNames,
  })
  const glacier = { store: new Store(initialState()), onAnswer: () => () => {}, actions: {} }
  let held
  const draw = () => (held = react.draw(() => usePlace({ source, glacier, workspace: 'main', columns: false, first })))
  draw()
  return {
    get now() { return held },
    draw,
    async ready() { held.onReady(); draw(); await turn(); draw() },
    at: () => address.addressShowing(held.nav),
    written,
  }
}

const had = 'fcwindow://ticket/t1?tab=changes&workspace=main'

test('the chat it launches on is not written over what the window had, before that is shown', async () => {
  const main = place({ had })
  main.now.onReady()
  main.draw()
  assert.deepEqual(main.written, [], 'the link the app was launched with is still being asked for')
  await turn()
  main.draw()
  assert.equal(main.at(), had)
  assert.deepEqual([...new Set(main.written)], [had])
})

test('a ticket opened from Needs you reopens on Needs you, with its question', async () => {
  const first = place()
  await first.ready()
  first.now.work()
  first.draw()
  first.now.row({ kind: 'need', id: 'n1', ticket: 't1' })
  first.draw()
  const again = place({ had: first.written.at(-1) })
  await again.ready()
  assert.equal(again.now.place, 'needs')
  assert.deepEqual(navigation.shown(again.now.nav).columns[0].page, { kind: 'ticket', id: 't1', part: null, agent: null, ask: 'n1' })
  assert.equal(again.written.at(-1), first.written.at(-1))
})

test('a place in a workspace not yet named is kept until the workspace is', async () => {
  const other = 'fcwindow://ticket/t2?workspace=later'
  const main = place({ had: other })
  await main.ready()
  assert.deepEqual(main.written, [])
})

test('a tapped notification that launched the app is not left for the window\'s old place', async () => {
  const main = place({ had })
  main.now.onReady()
  main.draw()
  // useWanted runs after usePlace in the same commit, so the tap has gone before the launch link is heard.
  main.now.go({ workspace: null, thing: { kind: 'list', place: 'landings' } })
  await turn()
  main.draw()
  assert.equal(main.now.place, 'landings')
  assert.equal(main.written.at(-1), 'fcwindow://landings?workspace=main')
})

test('a tap on a workspace not yet named is still waited for over the old place', async () => {
  const main = place({ had })
  main.now.onReady()
  main.draw()
  main.now.go({ workspace: 'later', thing: { kind: 'list', place: 'landings' } })
  await turn()
  main.draw()
  assert.equal(main.now.open, null)
  assert.deepEqual(main.written, [])
})

test('what the person presses before the launch link is heard is not undone', async () => {
  const main = place({ had })
  main.now.onReady()
  main.draw()
  main.now.work()
  main.draw()
  const pressed = main.at()
  await turn()
  main.draw()
  assert.notEqual(pressed, had)
  assert.equal(main.at(), pressed)
})

/// A Mac's system closes a page by itself too, and the app hears of it with the next press if not before (ov-2323). That press was
/// for the page: taken for the list under it, it went on to the chat.
test('Back pressed as the system closes the page goes to the list, and the next one to the chat', async () => {
  let state = { index: 0, routes: tabNames.TAB_IDS.map(name => ({ key: name, name })) }
  const container = { isReady: () => true, getRootState: () => state, dispatch: next => { state = next } }
  const main = place({ first: 'chat', container })
  await main.ready()
  main.now.tab('board')
  main.now.work()
  main.draw()
  main.now.tab('board')
  main.draw()
  main.now.row({ kind: 'ticket', id: 't1' })
  main.draw()
  const at = () => { main.draw(); return [main.now.chat, main.now.place, main.now.open?.item.id ?? null] }
  assert.deepEqual(at(), [false, 'board', 't1'])
  // The page is gone from the navigator, which has said nothing yet.
  state = { ...state, routes: state.routes.map(tab => tab.name === 'BoardTab' ? { ...tab, state: { index: 0, routes: tab.state.routes.slice(0, 1) } } : tab) }
  main.now.back()
  assert.deepEqual(at(), [false, 'board', null])
  main.now.back()
  assert.equal(at()[0], true)
})
