// The tab bar and the headers are the system's own (ov-2091): what the app asks
// of each system's, on which device, and that every tab and header has a name
// for VoiceOver and TalkBack. No device here: that the bars look as they should
// is for one to show (reports/ov-2091).

import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { sideColumn } from '../../glacier-core/src/select/layout.ts'
import { openedAt, PLACE_OF, ROOTS, TAB_IDS, tabOf, tabTitle } from '../src/wiring/tab-names.ts'
import { TAB_ICONS } from '../src/shared/icons.ts'
import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(app, file), 'utf8')

const glue = fileURLToPath(new URL('../.fc-web/farcooler_web.js', import.meta.url))
const core = existsSync(glue)
/// The app's own words, from the core.
async function wordsOf() {
  const mod = await import(glue)
  const { default: wasm } = await import(new URL('../.fc-web/bytes.js', import.meta.url))
  await mod.default({ module_or_path: Buffer.from(wasm, 'base64') })
  return JSON.parse(mod.glacierWords())
}
const plain = { screens: { home: 'Home', needs: 'Needs you', board: 'Board', landings: 'Landings' }, tabBar: 'Screens', orchestrator: 'Orchestrator' }

test('four tabs, which are the lists of a workspace\'s work: neither the orchestrator nor Plan is one', () => {
  assert.deepEqual(TAB_IDS, ['NeedsTab', 'BoardTab', 'LandingsTab', 'HomeTab'])
  for (const tab of TAB_IDS) assert.equal(tabOf(PLACE_OF[tab]), tab)
  // Home leads to what has no tab (ov-2095), and to no tab's own page (ov-2217).
  assert.doesNotMatch(read('src/wiring/screens/home.tsx'), /'Landings'|'Needs'|'Board'/)
  assert.equal(ROOTS.HomeTab, 'Home')
  assert.match(read('src/wiring/screens/home.tsx'), /way\('Plan'[^]*way\('Runner'[^]*way\('Account'[^]*way\('Device'/)
  // The web's bar at the foot has its orchestrator, and the first thing in its More is Plan.
  const bar = readFileSync(resolve(app, '../web/src/client/glacier/shell/TabBar.tsx'), 'utf8')
  assert.deepEqual([...bar.match(/PHONE_TABS[^\n]*freeze\(\[([^\]]*)\]/)[1].matchAll(/'(\w+)'/g)].map(m => m[1]), ['needs', 'board', 'home', 'landings'])
  const more = readFileSync(resolve(app, '../web/src/client/glacier/shell/MoreSheet.tsx'), 'utf8')
  assert.match(more.match(/<SidebarItem[^>]*>/)[0], /words\.screens\.plan/)
})

test('each tab has a name, in the core\'s words, which VoiceOver and TalkBack read', { skip: !core && 'no .fc-web (scripts/core-module.mjs)' }, async () => {
  const words = await wordsOf()
  assert.deepEqual(TAB_IDS.map(tab => tabTitle(words, tab)), ['Needs you', 'Board', 'Landings', 'Home'])
})

const motion = load('src/screens/motion.ts', {})
const Tab = { Navigator: 'Tab.Navigator', Screen: 'Tab.Screen' }
const stack = name => ({ Navigator: `${name}.Navigator`, Screen: `${name}.Screen` })
/// The tabs as a device on that system is asked for them.
function tabsOn(OS, { isPad = false, version = '26.2', ours = false, count = 3, still = false, insets = {}, columns = false } = {}) {
  const { AppTabs } = load('src/wiring/tabs.tsx', {
    'react-native': { Platform: { OS, isPad, Version: version }, StyleSheet: { create: styles => styles, absoluteFill: {} }, View: 'View' },
    react: { useMemo: make => make(), createContext: () => ({ Provider: 'Provider' }) }, 'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' }, '@farcooler/glacier-core/select/layout': { sideColumn },
    '../icons/tabs': { tabBarIcon: tab => `icon ${tab}` },
    '../screens/header': { headerOf: (screen, small, columns) => ({ header: screen, small, columns }) },
    '../screens/motion': { ...motion, useStill: () => still },
    '../shared/theme': { useTheme: () => ({ accentText: 'accentText', accentSoft: 'accentSoft', textMuted: 'textMuted', bgCard: 'bgCard' }) },
    './stack': { Stack: stack('Stack') }, './tab-names': { PLACE_OF, ROOTS, TAB_IDS, tabTitle }, './strip': { stripBy: columns => OS === 'ios' && parseInt(version, 10) >= 26 && !columns ? 'system' : 'card', Strip: 'Strip', useCount: () => count }, '../screens/kept-list': { ListTop: { Provider: 'ListTop' } },
    './tab-navigator': { createTabNavigator: () => Tab },
    '@react-navigation/native': { useIsFocused: () => true }, './settled': { useSettled: () => ({ pass: 'still' }) },
  })
  const pressed = []
  const app = { loaded: { words: plain }, workspace: 'w', frame: { insets: { left: 0, right: 0, ...insets } }, place: { back: 'back', tops: {}, pressed: name => pressed.push(name) } }
  const { type, props } = AppTabs({ app, ours, pages: { HomeTab: 'home', NeedsTab: 'needs', BoardTab: 'board', LandingsTab: 'landings' }, pageLayout: 'layout', columns, size: '', onFree() {} })
  assert.equal(type, Tab.Navigator)
  // A tab's stack, and nothing else where it has no two columns (ov-2216).
  const [{ props: page }, room] = props.children[2].props.children().props.children
  assert.equal(!!room, columns)
  const press = name => { props.screenListeners({ route: { name } }).tabPress(); return pressed.at(-1) }
  return { back: props.backBehavior, press, page: page.screenOptions({ route: { name: 'Ticket' } }), list: page.screenOptions({ route: { name: 'Landings' } }), options: props.screenOptions, first: props.initialRouteName, tabs: props.children }
}

test('iOS\'s tab bar is the system\'s, in its own material, with an icon and a name for each tab', () => {
  const { options, first, tabs } = tabsOn('ios')
  assert.equal(first, 'NeedsTab', 'Work is at first Needs you')
  assert.equal(options.tabBarControllerMode, 'tabBar')
  // A color of ours there turns the system's glass off.
  assert.deepEqual([options.tabBarStyle, options.tabBarBlurEffect], [undefined, 'systemDefault'])
  assert.equal(options.headerShown, false, 'the header is the page\'s own stack\'s')
  assert.deepEqual(tabs.map(tab => [tab.props.name, tab.props.options.title, tab.props.options.tabBarIcon]), [
    ['NeedsTab', 'Needs you', 'icon needs'], ['BoardTab', 'Board', 'icon board'], ['LandingsTab', 'Landings', 'icon landings'], ['HomeTab', 'Home', 'icon home'],
  ])
  // Its badge is read after its name.
  assert.deepEqual(tabs.map(tab => tab.props.options.tabBarBadge), [3, undefined, undefined, undefined])
  assert.equal(tabsOn('ios', { count: 0 }).tabs[0].props.options.tabBarBadge, undefined)
  for (const tab of tabs) assert.ok(TAB_ICONS[PLACE_OF[tab.props.name]], `${tab.props.name}'s icon is on the list`)
})

test('where a tab and a press of one lead is the model\'s to say, and a list has no button at its start', () => {
  for (const OS of ['ios', 'android']) {
    const { back, press, list, page } = tabsOn(OS)
    assert.equal(back, 'none')
    assert.equal(press('BoardTab'), 'BoardTab')
    assert.deepEqual([list.start, page.start], [undefined, undefined])
  }
})

test('the strip is iOS\'s own bar accessory where there is one', () => {
  const { bottomAccessory } = tabsOn('ios').options
  assert.deepEqual(['regular', 'inline'].map(placement => { const { type, props } = bottomAccessory({ placement }); return [type, props.small] }), [['Strip', false], ['Strip', true]])
  for (const [OS, version] of [['ios', '18.6'], ['android', 36]]) assert.ok(!('bottomAccessory' in tabsOn(OS, { version }).options), `${OS} ${version}: it is ours, under the list (shell.tsx)`)
  // As wide as the window, it was over both columns: with two, ours or the system's, the strip is the list's (ov-2285).
  assert.deepEqual([true, false].map(columns => 'bottomAccessory' in tabsOn('ios', { columns }).options), [false, true])
})

test('a page and a tab come and go as the system has them, and with Reduce Motion nothing moves', () => {
  for (const OS of ['ios', 'android']) {
    const { page, options } = tabsOn(OS)
    assert.ok(!('animation' in page) && !('animation' in options), 'the system\'s own')
  }
  // iOS's own cross-fade in place of its slide. Android's setting is for no animation at all.
  assert.deepEqual(['ios', 'android'].map(OS => { const { page, options } = tabsOn(OS, { still: true }); return [page.animation, options.animation] }), [['fade', 'none'], ['none', 'none']])
  // A sheet takes the same: it has none of its own to put over it.
  assert.doesNotMatch(read('src/screens/sheet.tsx').match(/SHEET_OPTIONS[^]*?\n\}/)[0], /animation/)
  // And the app moves nothing by itself but the chat over the work, which is where it goes at once with Reduce Motion (slide.tsx).
  // What a finger moves, and the chat over Workspaces (ov-2246): each is where it goes at once with Reduce Motion.
  const OWN = { 'wiring/front.tsx': /if \(still\) \{ across\.setValue\(to\)/, 'wiring/strip.tsx': /if \(now\.current\.still\) return x\.setValue\(0\)/, 'screens/workspaces-drawn.tsx': /if \(now\.current\.still\) \{ x\.setValue\(0\)/ }
  for (const [file, how] of Object.entries(OWN)) {
    assert.match(read(`src/${file}`), how, file)
    assert.equal(read(`src/${file}`).match(/Animated\.(timing|spring|decay|loop)/g).length, 1, file)
  }
  for (const file of readdirSync(join(app, 'src'), { recursive: true }).filter(file => /\.tsx?$/.test(file) && !file.startsWith('dom/'))) {
    // The Board's heads stick, on iOS by where its list is: they follow the finger (sticky.ios.tsx).
    // The message box grows and its Send comes, and neither moves with Reduce Motion (ov-2236).
    if (file === 'screens/message-field.tsx') {
      const source = read(`src/${file}`)
      assert.equal(source.match(/LayoutAnimation\.|Animated\.timing/g).length, 2)
      assert.match(source, /if \(!still\) LayoutAnimation/)
      assert.match(source, /if \(still\) at\.setValue\(1\)\s+else Animated\.timing/)
    } else if (file === 'screens/follows.tsx') {
      // What is centred in the conversation's place goes to the middle of what the keyboard leaves of it (ov-2314).
      const source = read(`src/${file}`)
      assert.equal(source.match(/LayoutAnimation|Animated\.timing/g).length, 1)
      assert.match(source, /if \(still\) top\.setValue\(covers\)\s+else Animated\.timing/)
    } else if (file !== 'screens/sticky.ios.tsx' && file !== 'wiring/slide.tsx' && !(file in OWN)) assert.doesNotMatch(read(`src/${file}`), /LayoutAnimation|Animated\.(timing|spring|decay|loop)|animated: true|scrollToEnd|reanimated/, file)
  }
})

test('Reduce Motion is heard as it is turned on, and a slow first answer does not undo that', async () => {
  let said, changed, answer
  const { useStill } = load('src/screens/motion.ts', {
    react: { useState: value => [value, now => { said = now }], useEffect: run => run() },
    'react-native': { AccessibilityInfo: { addEventListener: (_, heard) => { changed = heard; return { remove() {} } }, isReduceMotionEnabled: () => new Promise(done => { answer = done }) } },
  })
  useStill(); answer(true); await null; await null
  assert.equal(said, true)
  useStill(); changed(true); answer(false); await null; await null
  assert.equal(said, true)
})

test('an iPad has the system\'s top bar and sidebar', () => {
  const { options, first, tabs } = tabsOn('ios', { isPad: true })
  assert.equal(options.tabBarControllerMode, 'tabSidebar')
  assert.equal(first, 'NeedsTab')
  assert.deepEqual(tabs.map(tab => tab.props.name), TAB_IDS)
})

test('Android has Material\'s navigation bar, hidden with its tabs in place where our rail is', () => {
  const phone = tabsOn('android'), tablet = tabsOn('android', { ours: true })
  assert.deepEqual(phone.options.tabBarStyle, { backgroundColor: 'bgCard', display: 'flex' })
  assert.deepEqual([phone.options.tabBarLabelVisibilityMode, phone.options.tabBarActiveIndicatorColor], ['labeled', 'accentSoft'])
  assert.equal(tablet.options.tabBarStyle.display, 'none')
  assert.deepEqual(tablet.tabs.map(tab => tab.props.name), phone.tabs.map(tab => tab.props.name))
  assert.equal(tablet.first, 'NeedsTab')
})

test('Android\'s Back shows what is behind the app under the finger, once it would leave the app', () => {
  assert.equal(JSON.parse(read('app.json')).expo.android.predictiveBackGestureEnabled, true)
  // The one name the native half finds by itself, which R8 would change, and which React Native could.
  for (const file of ['modules/fc-device/android/src/main/java/dev/farcooler/device/FcDeviceModule.kt', 'modules/fc-device/android/consumer-rules.pro', 'node_modules/react-native/ReactAndroid/src/main/java/com/facebook/react/ReactActivity.java']) {
    assert.match(read(file), /mBackPressedCallback/, file)
  }
})

test('the Android module declares every library its Kotlin imports, as no other passes one on', () => {
  const at = 'modules/fc-device/android'
  const declared = [...read(`${at}/build.gradle`).matchAll(/^\s*implementation ['"]([^'":]+:[^'":]+)/gm)].map(m => m[1])
  /// Whose each package is. The system's, Java's and expo-modules-core's (its Gradle plugin's) need no line.
  const FROM = [
    [/^(android|java|javax|kotlin|org\.json|expo\.modules\.kotlin)\./, null],
    [/^com\.facebook\.react\./, 'com.facebook.react:react-android'],
    // React Native's `api` androidx.appcompat brings it.
    [/^androidx\.activity\./, 'com.facebook.react:react-android'],
    // androidx.appcompat's `api` in its turn (ov-2385).
    [/^androidx\.core\./, 'com.facebook.react:react-android'],
    // expo-modules-core's own `api`, whose scope a module starts its work in.
    [/^kotlinx\.coroutines\./, null],
    [/^androidx\.credentials\./, 'androidx.credentials:credentials'],
  ]
  const sources = readdirSync(join(app, at, 'src/main'), { recursive: true }).filter(file => /\.(kt|java)$/.test(file))
  const imports = sources.flatMap(file => [...read(`${at}/src/main/${file}`).matchAll(/^import (?:static )?([\w.]+)/gm)].map(m => m[1]))
  assert.ok(imports.includes('com.facebook.react.ReactActivity'))
  for (const name of imports) {
    const from = FROM.find(([its]) => its.test(name))
    assert.ok(from, `${name}: say here which library has it`)
    if (from[1]) assert.ok(declared.includes(from[1]), `${name} needs ${from[1]} in ${at}/build.gradle`)
  }
})

test('the first page of each tab has a large title on iOS, and what opens from it a small one', () => {
  const on = (OS, Version) => load('src/screens/header.tsx', { 'react-native': { Platform: { OS, Version }, StyleSheet: { create: styles => styles } } })
  const ios = on('ios', '26.2'), android = on('android', 36)
  for (const page of Object.values(ROOTS)) {
    assert.deepEqual(ios.headerOf(page), { ...ios.HEADER, headerLargeTitleEnabled: true }, page)
    // It shrinks only over a scroll view that starts under it.
    assert.ok(ios.SCROLLS.has(page), page)
    assert.deepEqual(android.headerOf(page), android.HEADER, page)
    // Beside another column's title (ov-2228), and by an iPhone Duo's side column (ov-2233), each is the same small one.
    assert.deepEqual(ios.headerOf(page, true), ios.HEADER, page)
  }
  for (const page of ['Plan', 'Runner', 'Account', 'Device']) assert.deepEqual(ios.headerOf(page), ios.HEADER, page)
  // A Mac's are small at every width (ov-2343).
  const mac = load('src/screens/header.tsx', { 'react-native': { Platform: { OS: 'ios', Version: '26.2' }, StyleSheet: { create: styles => styles } }, '../mac/is': { MAC: true } })
  for (const page of [...Object.values(ROOTS), 'Ticket']) assert.deepEqual(mac.headerOf(page), mac.HEADER, page)
  // A ticket's too is large (ov-2224), and small in a column. By the Duo's side column its page has it large, so it opens so.
  assert.equal(ios.headerOf('Ticket').headerLargeTitleEnabled, true)
  assert.deepEqual(ios.headerOf('Ticket', true, true), ios.HEADER)
  assert.equal(ios.headerOf('Ticket', true, false).headerLargeTitleEnabled, true)
  assert.deepEqual(android.headerOf('Ticket'), android.HEADER)
  // The Duo is small however it is held, so its titles don't change as it folds. A phone's are the system's own.
  assert.deepEqual([[{}, false], [{ left: 84 }, false], [{}, true]].map(([insets, columns]) => tabsOn('ios', { insets, columns }).page),
    [[false, false], [true, false], [true, true]].map(([small, columns]) => ({ header: 'Ticket', small, columns })))
  assert.deepEqual([{ left: 84, right: 0 }, { left: 0, right: 84 }, { left: 0, right: 0 }, { left: 62, right: 62 }].map(sideColumn), [true, true, false, false])
})

test('a column leaves the system\'s edge only at the side of the window it reaches', () => {
  for (const [column, edges] of [[null, { left: true, right: true }], [{ left: true, right: false }, { left: true, right: false }], [{ left: false, right: true }, { left: false, right: true }]]) {
    const { InSides } = load('src/screens/header.tsx', {
      '../shared/theme': { useTheme: () => ({ edge: 16 }) }, '../../modules/fc-device/title-edge': { TitleEdge: 'TitleEdge' },
      react: { createContext: () => null, useContext: () => column }, 'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' },
      'react-native': { Platform: { OS: 'ios', Version: '27.1' }, StyleSheet: { create: styles => styles } },
    })
    const { props } = InSides({ children: 'page' })
    assert.deepEqual(props.edges, edges)
    // What puts the title on the cards' own edge (ov-2233) is after the page, whose list iOS looks for first.
    assert.deepEqual([props.children[0], props.children[1].type, props.children[1].props.edge], ['page', 'TitleEdge', 16])
  }
})

test('every page\'s header has a title', { skip: !core && 'no .fc-web (scripts/core-module.mjs)' }, async () => {
  const words = await wordsOf()
  const wired = { loaded: { words }, runner: {}, connection: {}, frame: { layout: {} }, place: {}, boardTabs: [{}] }
  const titles = {}
  for (const file of readdirSync(join(app, 'src/wiring/screens'))) {
    const made = load(`src/wiring/screens/${file}`, {
      '../stack': { Stack: stack('Stack') }, react: { useState() {}, useMemo() {} },
      '../../screens/sheet': { SHEET_OPTIONS: { title: '', headerShown: false } }, '../tab-names': { SHEET: 'Sheet' }, // It has no header.
      '../../test-setup': { testSetup: { screens: [{ name: 'Core', title: 'The core' }] } },
    })
    // Workspaces is no page of the navigator's (front.tsx), and has a title of its own.
    if (file === 'workspaces.tsx') continue
    const make = Object.entries(made).find(([name]) => /Screens?$/.test(name))[1]
    for (const { props } of [make(wired, {})].flat()) titles[props.name] = props.options.title
  }
  assert.deepEqual(titles, {
    Account: 'Account', Board: words.screens.board, Core: 'The core', Home: words.screens.home, Landings: words.screens.landings, Plan: words.screens.plan, Needs: words.needs.title, Runner: 'Runner',
    // The ticket's own, once it has been read. A sheet has no header: its own first line says what it is.
    Ticket: 'Ticket', Sheet: '',
  })
  assert.match(read('src/App.tsx'), /name="Device" component=\{ThisDevice\} options=\{\{ title: 'This device' \}\}/)
  // And the chat's, which is ours and says it is a header.
  assert.equal(words.orchestrator.length > 0, true)
  assert.match(read('src/wiring/chat.tsx'), /accessibilityRole="header"[^>]*>\{name\}/)
  assert.match(read('src/screens/workspaces-drawn.tsx'), /accessibilityRole="header"[^>]*>\{title\}/)
})

test('our own rail says each tab\'s name, how many wait, and which is chosen', () => {
  const native = { StyleSheet: { create: styles => styles, hairlineWidth: 1 }, View: 'View', Pressable: 'Pressable' }
  const { AppNav } = load('src/screens/AppNav.tsx', {
    'react-native': native, 'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    '@farcooler/glacier-core/select/layout': { NAV_WIDTH: { rail: 72, full: 232 } }, '../shared/icons': { TAB_ICONS }, '../shared/theme': { useTheme: () => ({ type: {}, radius: {} }) },
  })
  const items = TAB_IDS.map(tab => ({ id: PLACE_OF[tab], icon: PLACE_OF[tab], label: tabTitle(plain, tab), ...(tab === 'NeedsTab' && { count: 3 }) }))
  const { props } = AppNav({ items, current: 'board', nav: 'rail', label: plain.tabBar, onGo() {} })
  assert.deepEqual([props.accessibilityRole, props.accessibilityLabel], ['tablist', 'Screens'])
  assert.deepEqual(props.children.map(({ props }) => [props.accessibilityRole, props.accessibilityLabel, props.accessibilityState.selected]), [
    ['tab', 'Needs you, 3', false], ['tab', 'Board', true], ['tab', 'Landings', false], ['tab', 'Home', false],
  ])
  // A name of one word stays whole on one line, and the long one doesn't grow past the rail.
  const rail = AppNav({ items: [{ id: 'long', icon: 'home', label: 'Orchestrator' }, ...items], current: 'board', nav: 'rail', label: plain.tabBar, onGo() {} })
  const names = rail.props.children.map(({ props }) => props.children[1].props)
  assert.deepEqual(names.map(name => [name.children, name.numberOfLines, !!name.adjustsFontSizeToFit, name.maxFontSizeMultiplier]), [
    ['Orchestrator', 1, true, 1], ['Needs you', 2, false, 1.3], ['Board', 1, true, 1.3], ['Landings', 1, true, 1.3], ['Home', 1, true, 1.3],
  ])
})

test('what is open in a tab starts over its list and any sheet of the list\'s', () => {
  const at = (...names) => openedAt(names.map(name => ({ name })))
  assert.deepEqual([at('Board'), at('Board', 'Ticket'), at('Board', 'Ticket', 'Sheet'), at('Board', 'Sheet'), at('Board', 'Sheet', 'Ticket')], [-1, 1, 1, -1, 2])
})
