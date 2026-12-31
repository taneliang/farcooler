// The sheets, menus, segments and alerts are the system's own (ov-2109): which
// part each system is asked for, what stands in where one fails, and that every
// control has a name for VoiceOver and TalkBack. No device here: how they look
// and what a screen reader says of them is for one to show (reports/ov-2109).
// That a sheet keeps what is typed is tab-frame.test.mjs's.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { ICONS } from '../src/shared/icons.ts'
import { SHEET, shownRoute } from '../src/wiring/tab-names.ts'
import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(app, file), 'utf8')
const sources = readdirSync(join(app, 'src'), { recursive: true }).filter(file => /\.tsx?$/.test(file)).map(file => `src/${file}`)

/// Every element in what was drawn, each component of ours drawn in its turn.
function parts(node, out = []) {
  if (Array.isArray(node)) for (const each of node) parts(each, out)
  else if (node && typeof node === 'object' && 'type' in node) {
    out.push(node)
    if (typeof node.type === 'function' && !node.type.prototype?.render) parts(node.type(node.props), out)
    else for (const value of Object.values(node.props ?? {})) if (value && typeof value === 'object') parts(value, out)
  }
  return out
}
const of = (type, all) => all.filter(each => each.type === type)

class SystemPart { render() {} }
/// SwiftUI's and Compose's modifiers, as `[name, what it was given]`.
const modifiers = new Proxy({}, { get: (_, name) => (...given) => [name, ...given] })
const given = (element, name) => element.props.modifiers?.find(([its]) => its === name)?.[1]
const theme = new Proxy({ touch: 44, type: new Proxy({}, { get: () => ({ fontSize: 16 }) }), radius: {} }, { get: (t, name) => t[name] ?? String(name) })
/// React's hooks, for one draw. `effects` run as they are met.
const hooks = (state = value => value) => ({
  useState: first => [state(typeof first === 'function' ? first() : first), () => {}], useRef: current => ({ current }), useEffect: run => { run() }, useLayoutEffect: run => { run() },
})
const flatten = style => Object.assign({}, ...[style].flat(Infinity).filter(Boolean))
const NATIVE = { View: 'View', Pressable: 'Pressable', TextInput: 'TextInput', ActivityIndicator: 'ActivityIndicator', StyleSheet: { create: styles => styles, flatten }, useWindowDimensions: () => ({ fontScale: 1 }) }
const OURS = { react: hooks(), 'react-native': NATIVE, '../shared/theme': { useTheme: () => theme, space: {} }, '../shared/text': { Text: 'Text' }, '../icons/Icon': { Icon: 'Icon' }, '../shared/icons': { ICONS }, './on-show': { useOnShow: () => true }, './system-part': { SystemPart }, './sheet': { Sheet: 'Sheet' } }

const ENTRIES = [
  { id: 'files', label: 'Files', icon: 'pencil' }, { separator: true, id: 'line' }, { id: 'on', label: 'Chosen', on: true }, { id: 'off', label: 'Not chosen', on: false },
  { id: 'close', label: 'Close', danger: true, disabled: true },
]

test('React Native\'s Modal is the sheet\'s way out of a page, a picture\'s whole screen and the palette alone, and the app has no switch to draw', () => {
  const using = name => sources.filter(file => new RegExp(`import [^;]*?\\b${name}\\b[^;]*? from 'react-native'`).test(read(file).replace(/import type[^\n]*\n/g, '').split('\n').filter(line => /^import /.test(line)).join('\n')))
  // The palette (⌘K, ov-2262) is over whatever is on show, a sheet too.
  assert.deepEqual(using('Modal'), ['src/screens/palette.tsx', 'src/screens/sheet.tsx', 'src/screens/viewer.tsx'])
  // What is over the page has a place for the palette, which iOS would refuse to present from under it (ov-2262).
  for (const file of ['src/screens/sheet.tsx', 'src/screens/viewer.tsx']) {
    assert.equal(read(file).match(/<PaletteSlot \/>/g)?.length, read(file).match(/<Modal |<SheetPage onClose/g).length, file)
  }
  // An alert of React Native's is the question's alone.
  assert.deepEqual(using('Alert'), ['src/screens/alert.tsx'])
  // None is the system's, and none is drawn by hand.
  assert.deepEqual(using('Switch'), [])
  assert.deepEqual(sources.filter(file => /accessibilityRole="switch"|role="switch"/.test(read(file))), [])
})

test('a sheet is the stack\'s own form sheet, as tall as what it holds', () => {
  const on = OS => load('src/screens/sheet.tsx', { 'react-native': { Platform: { OS } }, './sheet-page': { WEB_OPTIONS: {} } }).SHEET_OPTIONS
  for (const OS of ['ios', 'android']) {
    const { presentation, sheetAllowedDetents, sheetGrabberVisible, headerShown } = on(OS)
    assert.deepEqual([presentation, sheetAllowedDetents, sheetGrabberVisible, headerShown], ['formSheet', 'fitToContents', true, false], OS)
  }
  assert.deepEqual([on('ios').sheetCornerRadius, on('android').sheetCornerRadius], [undefined, 28])
  // Each tab with a page that opens one has its route.
  const tabs = read('src/App.tsx')
  for (const tab of ['needsScreen(app)', 'boardScreen(app, t)', 'landingsScreen(app)']) assert.ok(tabs.includes(`{${tab}}{ticketScreen(app)}{sheetScreen(app)}`), tab)
})

test('a sheet over a page is on that page\'s stack, and off it once the page isn\'t showing', async () => {
  const effects = []
  let kept, same = false
  const states = { routes: [{ key: 'Ticket-1', name: 'Ticket' }], index: 0 }
  let focused = true
  const heard = new Set()
  const page = {
    addListener: (_, listener) => { heard.add(listener); return () => heard.delete(listener) }, getState: () => states, isFocused: () => true, getParent: () => ({ addListener: page.addListener, isFocused: () => focused }),
    dispatch(action) {
      const made = typeof action === 'function' ? action(states) : action
      if (made.push) states.routes = [...states.routes, { key: `Sheet-${states.routes.length}`, ...made.push }]
      else states.routes = made.reset.routes
      states.index = states.routes.length - 1
    },
  }
  const navigation = {
    NavigationContext: 'page', NavigationRouteContext: 'route', CommonActions: { reset: reset => ({ reset }) }, StackActions: { push: (name, params) => ({ push: { name, params } }) },
  }
  const onShow = load('src/screens/on-show.ts', { '@react-navigation/native': navigation, '../wiring/tab-names': { shownRoute } })
  const { Sheet, SheetScreen } = load('src/screens/sheet.tsx', {
    '@react-navigation/native': navigation, 'react-native': { Platform: { OS: 'ios' } }, './sheet-page': { WEB_OPTIONS: {}, SheetPage: 'SheetPage' }, './on-show': onShow, '../wiring/tab-names': { SHEET },
    react: { ...hooks(), useState: first => [kept ??= first()], useContext: of => (of === 'page' ? page : { key: 'Ticket-1' }), useEffect: run => { if (!same) effects.push(run()) }, useLayoutEffect: run => { run() }, useSyncExternalStore: (_, now) => now() },
  })
  let closed = 0
  /// The page drawn again with nothing its effect waits for changed.
  const again = () => { same = true; drawn(true); same = false }
  const drawn = open => { const { type, props } = Sheet({ open, onClose: () => { closed++ }, children: 'what it holds' }); return type(props) }
  const names = () => states.routes.map(({ name }) => name)
  drawn(true)
  assert.deepEqual(names(), ['Ticket', 'Sheet'])
  assert.deepEqual(states.routes[1].params, { page: 'Ticket-1' })
  // Its content, and after it the palette's place (ov-2262).
  const [screen] = SheetScreen({ page: 'Ticket-1', sheet: states.routes[1].key, onEmpty() { assert.fail('it has something') } }).props.children
  assert.deepEqual([screen.type, screen.props.children], ['SheetPage', 'what it holds'])
  const [stop, gone] = effects
  // Another tab: the app takes the route away, and the page's sheet is still open.
  focused = false
  heard.forEach(each => each())
  assert.deepEqual(names(), ['Ticket'])
  gone()
  assert.equal(closed, 0)
  focused = true
  heard.forEach(each => each())
  assert.deepEqual(names(), ['Ticket', 'Sheet'])
  // Swiped down: the route goes by itself, and the page hears that it closed. The stack says it moved before the page
  // has drawn that, and once more after a draw with the sheet still open: neither puts it back.
  SheetScreen({ page: 'Ticket-1', sheet: 'swiped', onEmpty() {} })
  states.routes = states.routes.slice(0, 1)
  effects.at(-1)()
  assert.equal(closed, 1)
  heard.forEach(each => each())
  assert.deepEqual(names(), ['Ticket'])
  again()
  heard.forEach(each => each())
  assert.deepEqual(names(), ['Ticket'])
  // Opened again, it is there again.
  stop()
  drawn(true)
  assert.deepEqual(names(), ['Ticket', 'Sheet'])
  effects.at(-1)()
  await new Promise(done => setTimeout(done, 1))
  assert.deepEqual([names(), heard.size], [['Ticket'], 0])
})

test('the page on show is the one under a sheet', () => {
  assert.equal(shownRoute({ index: 1, routes: [{ key: 'b', name: 'Board' }, { key: 's', name: SHEET, params: { page: 'b' } }] }).name, 'Board')
})

const choices = () => load('src/screens/choices.tsx', OURS)
/// Each system's menu, over stand-ins for what it draws with.
const menus = (mac = false) => {
  const swift = Object.fromEntries(['Button', 'Divider', 'Host', 'Menu', 'RNHostView', 'Toggle'].map(name => [name, name]))
  return {
    ios: load('src/screens/menu.ios.tsx', { ...OURS, 'react-native': { ...NATIVE, Platform: { OS: 'ios', isMacCatalyst: mac } }, './choices': choices(), '@expo/ui/swift-ui': swift, '@expo/ui/swift-ui/modifiers': modifiers }).Menu,
    android: load('src/screens/menu.android.tsx', { ...OURS, './choices': choices(), '@expo/ui/community/menu': { MenuView: 'MenuView' } }).Menu,
  }
}
test('a menu is SwiftUI\'s on iOS and Compose\'s on Android, each with its name, and a sheet of choices if it fails', () => {
  const props = { name: 'Workspace, Main', id: 'board-workspace', entries: ENTRIES, onSelect: id => picked.push(id), children: 'Main' }
  const picked = []
  const { ios: iOS, android: Android } = menus()
  for (const [Menu, name] of [[iOS, 'Menu'], [Android, 'DropdownMenu']]) {
    const { type, props: { of: said, instead } } = Menu(props)
    assert.equal(type, SystemPart)
    assert.equal(said, name)
    assert.equal(of('Sheet', parts(instead)).length, 1, `${name}'s stand-in`)
  }
  const ios = parts(iOS(props).props.children)
  const [menu] = of('Menu', ios)
  assert.deepEqual([given(menu, 'accessibilityLabel'), given(menu, 'accessibilityIdentifier')], ['Workspace, Main', 'board-workspace'])
  // A Mac's own menu button has nothing of ours in it (ov-2260). An iPhone's is told nothing.
  const [macs] = of('Menu', parts(menus(true).ios(props).props.children)), dress = of => ['menuStyle', 'buttonStyle', 'menuIndicator'].map(name => given(of, name))
  assert.deepEqual([dress(macs), dress(menu)], [['button', 'plain', 'hidden'], [undefined, undefined, undefined]])
  assert.deepEqual(of('Button', ios).map(({ props }) => [props.label, props.systemImage, props.role, given(props && { props }, 'disabled')]), [['Files', ICONS['pencil'].ios, undefined, undefined], ['Close', undefined, 'destructive', true]])
  assert.deepEqual(of('Toggle', ios).map(({ props }) => [props.label, props.isOn]), [['Chosen', true], ['Not chosen', false]])
  assert.equal(of('Divider', ios).length, 1)
  of('Toggle', ios)[1].props.onIsOnChange(true)
  const android = parts(Android(props).props.children)
  const [view] = of('MenuView', android), [opener] = of('Pressable', android)
  assert.deepEqual([opener.props.accessibilityLabel, opener.props.accessibilityRole, opener.props.testID], ['Workspace, Main', 'button', 'board-workspace'])
  assert.deepEqual(view.props.actions.map(({ displayInline, subactions }) => [displayInline, subactions.map(each => [each.title, each.state, !!each.attributes.destructive, !!each.attributes.disabled])]), [
    [true, [['Files', undefined, false, false]]], [true, [['Chosen', 'on', false, false], ['Not chosen', 'off', false, false], ['Close', undefined, true, true]]],
  ])
  view.props.onPressAction({ nativeEvent: { event: 'files' } })
  assert.deepEqual(picked, ['off', 'files'])
  // One that is looked up as it opens: SwiftUI never says it opened.
  assert.equal(of('Sheet', parts(iOS({ ...props, onOpenChange() {} }))).length, 1)
  assert.equal(Android({ ...props, onOpenChange() {} }).type, SystemPart)
})

// Yoga lays out the host, and what is in it is only measured: a margin in there moves nothing.
test('a menu\'s button is placed by its host, and its box is drawn inside it', () => {
  const space = { 0: 2, 1: 4, 2: 8, 3: 12, 4: 16 }
  const themed = { ...OURS, '../shared/theme': { useTheme: () => theme, space } }
  const drawn = (Menu, root) => {
    const all = parts(root), [menu] = all.filter(each => each.type === Menu)
    const own = parts(menu.props.children ? Menu(menu.props).props.children : null)
    const host = own.find(each => each.type === 'Host' || each.type === 'MenuView')
    const [view] = [...of('View', own), ...of('Pressable', own)]
    return { host: flatten(host.props.style), box: flatten(typeof view.props.style === 'function' ? view.props.style({ pressed: false }) : view.props.style) }
  }
  const source = { onStatus() {}, workspaces: [{ id: 'a' }, { id: 'b' }], workspace: 'a' }
  for (const [OS, Menu] of Object.entries(menus())) {
    const { AttachButton } = load('src/screens/attaching.tsx', { ...themed, './menu': { Menu }, './pick': { HAS_CAMERA: true }, '@farcooler/glacier-core/select/hooks': { useGlacier: () => ({ actions: {} }) } })
    const attach = drawn(Menu, AttachButton({ draftKey: 'a', words: { attach: 'Attach', attachFrom: {} }, testID: 'attach' }))
    // No `alignSelf`, so the message box's row has it at its foot, beside Send.
    assert.deepEqual(attach.host, {}, `${OS}: Attach`)
    // Its fill is the glass under it (message-field.tsx).
    assert.deepEqual([attach.box.width, attach.box.height, attach.box.borderRadius, 'backgroundColor' in attach.box], [44, 44, 22, false], `${OS}: Attach`)
    // + opens Photos, Camera and Files, each with its icon (ov-2236).
    const [plus] = parts(AttachButton({ draftKey: 'a', words: { attach: 'Attach', attachFrom: { photos: 'Photos', camera: 'Camera', files: 'Files' } }, testID: 'attach' })).filter(each => each.type === Menu)
    assert.deepEqual(plus.props.entries.map(({ label, icon }) => [label, icon]), [['Photos', 'image'], ['Camera', 'camera'], ['Files', 'folder']], `${OS}: Attach`)

    const { SpaceSwitch } = load('src/screens/Spaces.tsx', { ...themed, './menu': { Menu }, '../runner/link': { labelOf: ({ id }) => id }, './behind': { Behind: 'Behind' }, react: { ...hooks(), useContext: () => ({ slim: false }), useSyncExternalStore: (_, now) => now() } })
    const { spaceOf } = load('src/wiring/chat.tsx', { ...themed, '../screens/Spaces': { SpaceSwitch }, react: { ...hooks(), createContext: () => ({}) } })
    const name = edge => drawn(Menu, spaceOf({ loaded: { words: {} }, connection: { source } }, 'chat', edge))
    // In the chat's head, and over a list on its cards' own edge, less what its press shows round it.
    assert.deepEqual([name().host, name(16).host.marginHorizontal], [{ alignSelf: 'flex-start', maxWidth: '100%', marginHorizontal: -12 }, 4], OS)
    assert.deepEqual([name().box.minHeight, name().box.paddingHorizontal, name().box.flexDirection], [44, 12, 'row'], OS)
    // The Board's is given the page's margin, less what its press shows round it.
    assert.deepEqual(drawn(Menu, SpaceSwitch({ source, label: '', id: 'board', style: { marginHorizontal: 4 } })).host.marginHorizontal, 4, `${OS}: the Board`)
  }
})

test('a sheet of choices names itself, each choice and its way out', () => {
  const all = parts(choices().ChoiceMenu({ name: 'More', title: 'What to do', entries: ENTRIES, onSelect() {}, cancel: 'Cancel', children: '⋯' }))
  const [opener, ...rows] = of('Pressable', all)
  assert.deepEqual([opener.props.accessibilityLabel, opener.props['aria-haspopup']], ['More', 'menu'])
  assert.equal(all.find(each => each.props.accessibilityRole === 'menu').props.accessibilityLabel, 'What to do')
  assert.deepEqual(rows.map(({ props }) => [props.accessibilityRole, props['aria-checked'], !!props.disabled]), [['menuitem', undefined, false], ['radio', true, false], ['radio', false, false], ['menuitem', undefined, true], ['button', undefined, false]])
  // Each is named by its words, which are in it.
  assert.deepEqual(rows.map(row => of('Text', parts(row)).map(each => each.props.children).join()), ['Files', 'Chosen', 'Not chosen', 'Close', 'Cancel'])
})

test('a ticket\'s ⋯ is the header\'s own menu on iOS, and Material\'s under a button on Android', () => {
  const { headerMenu } = load('src/screens/header.tsx', { ...OURS, react: { ...hooks(), createContext: () => ({}) }, 'react-native': { ...NATIVE, Platform: { OS: 'ios', Version: '26' } }, './menu': { Menu: 'Menu' } })
  const picked = []
  const options = headerMenu({ of: 'ellipsis', title: 'More', id: 'ticket-more', entries: ENTRIES, onSelect: id => picked.push(id) })
  const [item] = options.unstable_headerRightItems()
  assert.deepEqual([item.type, item.accessibilityLabel, item.identifier, item.icon.name], ['menu', 'More', 'ticket-more', ICONS.ellipsis.ios])
  const [files, rest] = item.menu.items
  assert.deepEqual([files.label, rest.inline, rest.items.map(each => [each.label, each.state, !!each.destructive, !!each.disabled])], ['Files', true, [['Chosen', 'on', false, false], ['Not chosen', 'off', false, false], ['Close', undefined, true, true]]])
  rest.items[0].onPress()
  assert.deepEqual(picked, ['on'])
  const [menu] = of('Menu', parts(options.headerRight()))
  assert.deepEqual([menu.props.name, menu.props.id], ['More', 'ticket-more'])
})

const TABS = [{ id: 'activity', label: 'Activity' }, { id: 'terminal', label: 'Terminal' }, { id: 'changes', label: 'Changes', count: 12 }, { id: 'brief', label: 'Brief' }]
test('segments are SwiftUI\'s Picker on iOS and Compose\'s row on Android, and drawn by hand where a name wouldn\'t fit', () => {
  const at = width => ({ ...OURS, react: hooks(value => (value === null ? width : value)) })
  const picked = []
  const props = { label: 'Ticket', id: 'ticket-tab', items: TABS, value: 'changes', onChange: id => picked.push(id) }
  const swift = Object.fromEntries(['Host', 'Picker', 'Text'].map(name => [name, name]))
  const row = Object.fromEntries(['Host', 'SingleChoiceSegmentedButtonRow', 'Text'].map(name => [name, name]))
  const SegmentedButton = Object.assign(() => null, { Label: 'Label' })
  const on = (OS, width) => {
    const had = at(width)
    const drawn = load('src/screens/drawn-segments.tsx', had)
    const file = OS === 'ios' ? { '@expo/ui/swift-ui': swift, '@expo/ui/swift-ui/modifiers': modifiers } : { '@expo/ui/jetpack-compose': { ...row, SegmentedButton }, '@expo/ui/jetpack-compose/modifiers': modifiers }
    return load(`src/screens/segments.${OS}.tsx`, { ...had, './drawn-segments': drawn, ...file }).Segments(props)
  }
  const system = root => parts(root).find(each => each.type === SystemPart)
  // An iPhone's page fits the four names; an Android phone's doesn't, with the check beside them, and a tablet's does.
  assert.ok(system(on('ios', 358)) && system(on('android', 740)))
  for (const [OS, width] of [['ios', 200], ['android', 379]]) {
    const all = parts(on(OS, width))
    assert.equal(all.some(each => each.type === SystemPart), false, OS)
    const list = all.find(each => each.props.accessibilityRole === 'tablist')
    assert.equal(list.props.accessibilityLabel, 'Ticket')
    assert.deepEqual(of('Pressable', all).map(({ props }) => [props.testID, props.accessibilityRole, props['aria-selected']]), TABS.map(({ id }) => [`ticket-tab-${id}`, 'tab', id === 'changes']))
  }
  assert.equal(of('Pressable', parts(system(on('ios', 358)).props.instead)).length, 4, 'the stand-in')
  const [picker] = of('Picker', parts(system(on('ios', 358)).props.children))
  assert.deepEqual([given(picker, 'pickerStyle'), given(picker, 'accessibilityLabel'), picker.props.selection], ['segmented', 'Ticket', 'changes'])
  assert.deepEqual(of('Text', parts(picker)).map(text => [text.props.children, given(text, 'tag')]), [['Activity', 'activity'], ['Terminal', 'terminal'], ['Changes 12', 'changes'], ['Brief', 'brief']])
  picker.props.onSelectionChange('brief')
  const tablet = on('android', 740)
  assert.deepEqual([tablet.props.accessibilityRole, tablet.props.accessibilityLabel], ['radiogroup', 'Ticket'])
  const buttons = parts(tablet).filter(each => each.type === SegmentedButton)
  assert.deepEqual(buttons.map(({ props }) => [props.selected, given({ props }, 'testID')]), TABS.map(({ id }) => [id === 'changes', `ticket-tab-${id}`]))
  assert.deepEqual(buttons.map(button => of('Text', parts(button.props.children))[0].props.children), ['Activity', 'Terminal', 'Changes 12', 'Brief'])
  buttons[0].props.onClick()
  assert.deepEqual(picked, ['brief', 'activity'])
})

const ASK = { id: 'ticket-ask', title: 'Close Terminal', text: 'What runs in it stops.', dismiss: 'Cancel', primary: 'Close Terminal', destructive: true }
test('a question is UIKit\'s alert on iOS and Material\'s dialog on Android, and React Native\'s if that fails', () => {
  const alerts = [], heard = []
  const native = { ...OURS, 'react-native': { ...NATIVE, Alert: { alert: (...given) => alerts.push(given) } } }
  const alert = load('src/screens/alert.tsx', native)
  const props = { ...ASK, onClose: () => heard.push('close'), onSubmit: () => heard.push('submit') }
  assert.equal(load('src/screens/ask.ios.tsx', { './alert': alert }).Ask, alert.AskAlert)
  alert.AskAlert(props)
  const [title, text, buttons, { onDismiss }] = alerts[0]
  assert.deepEqual([title, text, buttons.map(({ text, style }) => [text, style])], ['Close Terminal', 'What runs in it stops.', [['Cancel', 'cancel'], ['Close Terminal', 'destructive']]])
  buttons[1].onPress()
  onDismiss()
  assert.deepEqual(heard, ['submit', 'close'])
  // Being tried, it isn't up; failed, it is again, with why.
  alert.AskAlert({ ...props, busy: true })
  assert.equal(alerts.length, 1)
  alert.AskAlert({ ...props, failed: 'It is still running.' })
  assert.equal(alerts[1][1], 'It is still running.\n\nWhat runs in it stops.')

  const AlertDialog = Object.assign(() => null, { Title: 'Title', Text: 'Said', ConfirmButton: 'Confirm', DismissButton: 'Dismiss' })
  const { Ask } = load('src/screens/ask.android.tsx', { ...native, './alert': alert, '@expo/ui/jetpack-compose': { AlertDialog, Host: 'Host', Text: 'Text', TextButton: 'TextButton' }, '@expo/ui/jetpack-compose/modifiers': modifiers })
  const drawn = Ask(props)
  assert.deepEqual([drawn.type, drawn.props.of, drawn.props.instead.type], [SystemPart, 'AlertDialog', alert.AskAlert])
  const all = []
  parts(drawn.props.children, all)
  const dialog = all.find(each => each.type === AlertDialog)
  for (const value of [].concat(dialog.props.children)) parts(value, all)
  const texts = all.filter(each => each.type === 'TextButton')
  assert.deepEqual([...new Set(texts.map(button => button.props.children.props.children))].sort(), ['Cancel', 'Close Terminal'])
  dialog.props.onDismissRequest()
  assert.equal(heard.at(-1), 'close')
})

test('a sheet with a field names the field and both answers', () => {
  const action = load('src/shared/Action.tsx', { ...OURS, './theme': OURS['../shared/theme'], './text': OURS['../shared/text'], './web': { WEB: false }, './look': { look: () => ({}) }, './group': { inPairs: () => true } })
  const spinner = load('src/screens/spinner.tsx', OURS)
  const button = load('src/screens/kit-button.tsx', { ...OURS, '../shared/Action': action, './spinner': spinner })
  const { Form } = load('src/screens/form.tsx', { ...OURS, '../shared/Action': action, './kit-button': button })
  const all = parts(Form({ ...ASK, title: 'Rename Terminal', primary: 'Rename', destructive: false, busy: true, onClose() {}, onSubmit() {}, field: { label: 'Name', value: 'typed', onChange() {} } }))
  const [field] = of('TextInput', all)
  assert.deepEqual([field.props.accessibilityLabel, field.props.value], ['Name', 'typed'])
  const [dismiss, primary] = of('Pressable', all)
  assert.equal(of('Text', parts(dismiss))[0].props.children, 'Cancel')
  // While it is tried a spinner is over its words, which keep their room unseen, and it still has its name.
  assert.deepEqual([primary.props.accessibilityLabel, primary.props['aria-busy'], primary.props.disabled, of('ActivityIndicator', parts(primary)).length], ['Rename', true, true, 1])
  assert.equal(flatten(of('Text', parts(primary))[0].props.style).opacity, 0)
  assert.equal(all.find(each => each.props.accessibilityRole === 'header').props.children, 'Rename Terminal')
})
