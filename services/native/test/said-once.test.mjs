// A lost connection is said once in a window (ov-2345): by the list, by the chat in its own column, or by what is beside
// the list's place, whichever is there. Over the shell, a tab's columns and the chat, each drawn with no renderer.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { WAYS } from '@farcooler/glacier-core/select/navigation'
import { load } from './load.mjs'

const ways = load('src/wiring/ways.ts', { '@farcooler/glacier-core/select/navigation': { WAYS } })

const Provider = name => ({ Provider: name })
const all = (node, type) => Array.isArray(node) ? node.flatMap(each => all(each, type))
  : node?.props ? [...(node.type === type ? [node] : []), ...Object.values(node.props).flatMap(each => all(each, type))] : []
const one = (node, type) => all(node, type)[0]

/// React's hooks that these three use, each effect run after its draw and the component drawn again on a change.
function hooks() {
  const kept = []
  let at = 0, changed = false, effects = []
  const slot = make => kept[at++] ??= make()
  const memo = (make, deps) => {
    const i = at++
    if (!kept[i] || deps.some((dep, n) => dep !== kept[i].deps[n])) kept[i] = { deps, value: make() }
    return kept[i].value
  }
  const react = {
    createContext: value => ({ Provider: 'Provider', value }),
    useContext: of => of.value,
    useState: first => {
      const held = slot(() => ({ value: typeof first === 'function' ? first() : first }))
      return [held.value, next => { const now = typeof next === 'function' ? next(held.value) : next; changed ||= now !== held.value; held.value = now }]
    },
    useRef: current => slot(() => ({ current })),
    useMemo: memo, useCallback: (made, deps) => memo(() => made, deps),
    useEffect: () => {},
    useLayoutEffect: (run, deps) => {
      const held = slot(() => ({}))
      if (!held.deps || deps.some((dep, i) => dep !== held.deps[i])) effects.push(() => { held.deps = deps; run() })
    },
  }
  const draw = component => {
    let drawn
    do {
      at = 0; changed = false
      drawn = component()
      for (const effect of effects.splice(0)) effect()
    } while (changed)
    return drawn
  }
  return { react, draw }
}

/// A window with a tab's two columns in the system's split view, and the chat in its own column or not.
function window({ chatBeside, opened }) {
  const theme = { useTheme: () => ({ type: { bar: {}, detail: {}, button: {} } }), space: {} }
  const native = { Platform: { OS: 'ios' }, StyleSheet: { create: of => of }, View: 'View', Pressable: 'Pressable', useWindowDimensions: () => ({ height: 900, fontScale: 1 }) }

  const shellHooks = hooks()
  const { Shell } = load('src/wiring/shell.tsx', {
    react: shellHooks.react, 'react-native': native, '@react-navigation/native': { NavigationContainer: 'NavigationContainer' },
    '@farcooler/glacier-core/select/layout': { columnsOf: () => ({ list: 320, gap: 0, stack: null }), NAV_WIDTH: {} },
    '@farcooler/glacier-core/select/navigation': { askable: () => null }, '../screens/keys-here': { keysHere: { boxes: new Map() } }, './settled': { SETTLE: 0 },
    '../../modules/fc-device': { FcDevice: {} }, '../../modules/fc-device/mac-hand': { MacHand: null }, '../mac/hands': { Doors: Provider('Doors') }, '../shared/hand': { Hands: Provider('Hands') },
    '../screens/motion': { useStill: () => false }, '../shared/shows': { PaneShows: Provider('PaneShows') }, '../shared/theme': theme, './front': { Front: 'Front' }, './spaces-menu': { SpacesMenu: 'SpacesMenu' }, './screens/workspaces': {},
    './chat': { Chat: 'Chat' }, './columns': { ChatBeside: Provider('ChatBeside'), ColumnsHere: Provider('ColumnsHere'), Foot: Provider('Foot') },
    './slide': { Lift: Provider('Lift'), useSlide: () => ({}) }, './still-words': { Still: 'Still', StillWork: 'StillWork', useStillWords: () => ({}), useStillWork: () => ({}) },
    '../screens/split': { SPLIT: true }, './strip': { stripBy: () => 'glass' }, './ways': ways, './tab-navigator': { SYSTEM_BAR: true }, './tabs': { AppTabs: 'AppTabs' },
  })
  const frame = { fold: null, layout: { list: 320, nav: 'tabs' }, edges: { left: 0, right: 0, bottom: 0 }, insets: { top: 0, right: 0, bottom: 0, left: 0 }, width: 1440, height: 900, beside: chatBeside ? 360 : null, fits: true, onNav() {} }
  const shell = () => shellHooks.draw(() => Shell({ app: { connection: {}, frame, loaded: { words: { screens: {} } }, workspace: 'w', place: { nav: { listing: false }, aside: chatBeside } }, colors: {}, pages: {} }))

  const columnsHooks = hooks()
  const ChatBeside = columnsHooks.react.createContext
  const columns = load('src/wiring/columns.tsx', {
    react: { ...columnsHooks.react, createContext: ChatBeside },
    '@react-navigation/native': {
      createNavigatorFactory: navigator => navigator, useIsFocused: () => true, StackRouter: {},
      useNavigationBuilder: () => ({
        state: { index: 0, routes: [{ key: 'landings', name: 'Landings' }, ...(opened ? [{ key: 'ticket', name: 'Ticket' }] : [])] },
        navigation: {}, describe() {}, descriptors: { landings: { options: {} }, ticket: { options: {} } }, render: of => of,
      }),
    },
    '@react-navigation/native-stack': { NativeStackView: 'Pages' }, 'react-native': native, 'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' },
    '../screens/column': { BesideList: Provider('BesideList'), ColumnSides: Provider('ColumnSides'), ListRoom: Provider('ListRoom') }, '../screens/Connection': { Connected: 'Connected', SaidBeside: Provider('SaidBeside') },
    '../screens/header': { headerStart: () => ({}), marked: of => of }, '../screens/kept-list': { ListTop: Provider('ListTop') }, '../screens/split': { SPLIT: true },
    '@farcooler/glacier-core/select/navigation': { isTable: place => place === 'board' }, '../shared/icons': { SCREEN_ICONS: {}, TAB_ICONS: {} }, '../shared/theme': theme, './split': { SplitColumns: 'SplitColumns' }, './tab-names': { openedAt: routes => routes.length > 1 ? 1 : -1, PLACE_OF: { BoardTab: 'board', LandingsTab: 'landings' } },
  })
  // The shell's word to the columns, and where they are, as the two contexts would give them.
  columns.ColumnsHere.value = { columns: { list: 320, gap: 0, stack: null }, left: 0 }
  Object.defineProperty(columns.ChatBeside, 'value', { get: () => one(shell(), 'ChatBeside').props.value })
  const tab = () => columnsHooks.draw(() => columns.createColumnsNavigator({}))

  const chatHooks = hooks()
  const { Chat } = load('src/wiring/chat.tsx', {
    react: chatHooks.react, 'react-native': native, '@farcooler/glacier-core/select/layout': { READING: 672 }, '../screens/Connection': { MarkAt: Provider('MarkAt'), SaidBeside: Provider('SaidBeside') },
    '../screens/head-button-drawn': { GROWS: 2 }, '../screens/keyboard': { useKeyboard: () => 0 }, '../screens/header': { Clear: 'Clear', HEAD: 60 }, '../screens/behind': { Behind: Provider('Behind'), Bar: 'Bar', Plate: 'Plate' },
    '../shared/shows': { PaneShows: Provider('PaneShows') }, '../shared/theme': theme, './strip': { useCount: () => 0 }, './ways': ways, './slide': { Gripped: 'Gripped' },
    '@farcooler/glacier-core/select/chats': { elsewhere: () => 0 },
  })
  const chat = () => {
    // The front gives the chat its part of the window.
    const { props } = one(shell(), 'Front').props.children({ width: 360, insets: frame.insets })
    const app = { ...props.app, loaded: { words: { screens: {}, chats: { elsewhere: {} } } }, spaces: { rows: [] }, place: { screen: chatBeside ? 'beside' : 'over', aside: chatBeside, talks: chatBeside } }
    return chatHooks.draw(() => Chat({ ...props, app }))
  }

  return {
    hide(away) { one(tab(), 'SplitColumns').props.onHidden(away); tab() },
    /// Who says a lost connection now.
    says() {
      const drawn = tab(), split = one(drawn, 'SplitColumns').props
      const who = split.alone ? [] : ['list']
      if (chatBeside && !one(chat(), 'SaidBeside').props.value) who.push('chat')
      const beneath = one(split.open, 'SaidBeside')
      // With nothing opened, that column says it through the `Connected` round "Nothing opened".
      if (!beneath.props.value && (opened || one(beneath, 'Connected'))) who.push('open')
      return who
    },
  }
}

for (const chatBeside of [true, false]) {
  for (const opened of [true, false]) {
    test(`a loss is said once: the chat ${chatBeside ? 'beside' : 'put away'}, ${opened ? 'a ticket' : 'nothing'} opened`, () => {
      const app = window({ chatBeside, opened })
      assert.deepEqual(app.says(), ['list'])
      app.hide(true)
      assert.deepEqual(app.says(), [chatBeside ? 'chat' : 'open'])
      app.hide(false)
      assert.deepEqual(app.says(), ['list'])
    })
  }
}

// Workspaces (ov-2246) says it where no chat is beside it: alone, or beside "Nothing opened".
for (const [front, at, says] of [['list', 'w', true], ['list', null, true], ['both', 'w', false], ['both', null, true]]) {
  test(`Workspaces with the front at ${front} and ${at ? 'a' : 'no'} chat ${says ? 'says' : 'leaves'} a loss`, () => {
    const { WorkspacesPage } = load('src/wiring/screens/workspaces.tsx', {
      react: { useMemo: make => make(), useState: first => [first, () => {}] }, '@farcooler/glacier-core/select/hooks': { useSelector: () => true }, '../../screens/Workspaces': { Workspaces: 'Workspaces' },
      '../../screens/Connection': { ConnectionLine: 'ConnectionLine', MarkAt: Provider('MarkAt'), SaidBeside: Provider('SaidBeside'), useSpins: () => false },
    })
    const app = { spaces: { rows: [] }, place: { front, nav: { at } }, loaded: { words: {} }, connection: {} }
    const { line } = WorkspacesPage({ app, part: { insets: {} } }).props
    assert.equal(!line.props.value, says)
    assert.equal(one(line, 'ConnectionLine').props.topic, 'chats')
  })
}
