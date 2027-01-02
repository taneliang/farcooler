// The app's look is each system's own (ov-2089). Our accent is ours, so this
// holds it to every one of their grounds: iOS's as published
// (src/shared/system-values.json), and Material's at the tones its palette is
// made of, so whatever the wallpaper is. With it: that the shared tokens bring
// the app no neutral, that its header has no color of ours and hides nothing,
// and that iOS's text has a style of iOS's at every size. What a phone draws is
// for a phone to show (reports/ov-2089).

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import ts from 'typescript'

import { load } from './load.mjs'
import { ANDROID, contrast, GROUNDS, IOS, IOS_STATES, moreContrast } from '../src/shared/system-colors.ts'
import { apple } from '../src/shared/theme-apple.ts'
import { material } from '../src/shared/theme-material.ts'
import * as tokens from '../src/shared/tokens.ts'

const app = resolve(import.meta.dirname, '..')
const read = file => readFileSync(join(app, file), 'utf8')
const values = JSON.parse(read('src/shared/system-values.json'))

const hex = parts => `#${parts.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')}`
const parts = color => color.startsWith('#')
  ? [1, 3, 5, 7].map(at => parseInt(color.slice(at, at + 2) || 'ff', 16)).map((c, i) => i === 3 ? c / 255 : c)
  : color.match(/[\d.]+/g).map(Number)
/// `color` as it looks over an opaque one.
const over = (color, under) => {
  const [r, g, b, a = 1] = parts(color), below = parts(under)
  return hex([r, g, b].map((c, i) => c * a + below[i] * (1 - a)))
}
/// The gray of a Material tone (CIE L*): a tone's contrast is the same in every hue.
const tone = t => {
  const y = t > 8 ? ((t + 16) / 116) ** 3 : t / 903.3
  return hex(Array(3).fill(255 * (y <= 0.0031308 ? 12.92 * y : 1.055 * y ** (1 / 2.4) - 0.055)))
}

/// The accent as words and under its own soft fill, a filled button's words and the button itself, on one ground.
function holds(where, ground, { accent, accentText, accentSoft, onAccent, accentPressed }, text = 4.5, soft = 3) {
  const at = (what, color, on, least) => {
    const got = contrast(color, on)
    assert.ok(got >= least, `${what} on ${where}: ${got.toFixed(2)}:1, under ${least}:1`)
    return got
  }
  return {
    words: at('accent words', accentText, ground, text),
    soft: at('accent words over the soft fill', accentText, over(accentSoft, ground), soft),
    fill: at('an accent fill', accent, ground, 3),
    button: Math.min(at('a button\'s words', onAccent, accent, 4.5), at('a pressed button\'s words', onAccent, accentPressed, 4.5)),
  }
}
const strong = ours => ({ ...ours, accent: ours.accentPressed, accentText: ours.accentPressed })
const least = {}
const keep = (name, got) => { for (const [k, v] of Object.entries(got)) (least[name] ??= {})[k] = Math.min(least[name][k] ?? 99, v) }

for (const scheme of ['light', 'dark']) {
  test(`our accent reads on every iOS ground, ${scheme}`, () => {
    for (const more of [false, true]) {
      const system = { ...values.ios[scheme], ...(more ? values.ios[`${scheme}Contrast`] : {}) }
      const ours = more ? strong(tokens[scheme]) : tokens[scheme]
      const opaque = ['bgPanel', 'bgRaised', 'bgCard']
      for (const part of GROUNDS) {
        const color = system[IOS[part]]
        assert.ok(color, `${IOS[part]} has no value for ${scheme}`)
        // A fill is see-through: it is held on each ground it is drawn on.
        for (const under of opaque.includes(part) ? [null] : opaque) {
          const ground = under ? over(color, system[IOS[under]]) : color
          // The primary button (ov-2217) is on a page or a card, and its words read there as others do.
          // More contrast is 7:1 on a page, a sheet or a card, and still 4.5:1 on a fill over one.
          keep(`iOS ${scheme}${more ? ', increased contrast' : ''}`, holds(`${part}${under ? ` over ${under}` : ''}, ${scheme}${more ? ', increased contrast' : ''}`, ground, ours, more && !under ? 7 : 4.5, part === 'bgPanel' || part === 'bgCard' ? 4.5 : 3))
        }
      }
    }
  })

  test(`our accent reads on every Android ground, whatever the wallpaper, ${scheme}`, () => {
    // The tones Material makes each ground of, in light and dark.
    const tones = {
      surface: [98, 6], surfaceContainer: [94, 12], surfaceContainerHigh: [92, 17], surfaceContainerHighest: [90, 22],
    }
    for (const part of GROUNDS) {
      const t = tones[ANDROID[part]]
      assert.ok(t, `${ANDROID[part]}: its tone isn't known here`)
      const ground = tone(t[scheme === 'light' ? 0 : 1])
      keep(`Android ${scheme}`, holds(`${ANDROID[part]}, ${scheme}`, ground, tokens[scheme]))
      keep(`Android ${scheme}, increased contrast`, holds(`${ANDROID[part]}, ${scheme}, increased contrast`, ground, strong(tokens[scheme]), t[0] === 90 ? 4.5 : 7))
      // The baseline palette, which a phone before Android 12 has, is at those tones.
      assert.ok(Math.abs(contrast(values.android[scheme][ANDROID[part]], '#000000') / contrast(ground, '#000000') - 1) < 0.04, `${ANDROID[part]} in ${scheme} isn't at its tone`)
    }
  })

  test(`Material's own contrast setting is seen in its palette, ${scheme}`, () => {
    const dark = scheme === 'dark'
    // onSurfaceVariant's tone at the standard step, by Material's rule; and the least the next step gives.
    const surface = tone(dark ? 6 : 98)
    assert.equal(moreContrast({ surface, onSurfaceVariant: tone(dark ? 80 : 30) }, dark), false)
    assert.equal(moreContrast(values.android[scheme], dark), false)
    assert.equal(moreContrast({ surface, onSurfaceVariant: tone(dark ? 90 : 20) }, dark), true)
    const plain = material(values.android[scheme], dark, false, false)
    const asked = material(values.android[scheme], dark, true, false)
    assert.equal(plain.accentText, tokens[scheme].accentText)
    assert.equal(asked.accentText, tokens[scheme].accentPressed)
    assert.equal(asked.accent, tokens[scheme].accentPressed)
  })
}

test('the least each comes to, for the report', t => {
  for (const [name, got] of Object.entries(least)) t.diagnostic(`${name}: ${Object.entries(got).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ')}`)
})

test('the light neutrals are UIKit\'s, by React Native\'s copy of them', () => {
  const copy = read('node_modules/react-native/ReactCommon/react/renderer/graphics/platform/ios/react/renderer/graphics/RCTPlatformColorUtils.mm')
  // systemGray and the hues are left out: iOS 26 has newer ones than the copy.
  for (const name of new Set(Object.values(IOS).filter(n => n !== 'systemRed' && n !== 'systemGray'))) {
    const at = copy.match(new RegExp(`@"${name}"[^}]*?0x([0-9A-Fa-f]{8})`))
    assert.ok(at, `React Native has no ${name}`)
    const want = values.ios.light[name].slice(1).padEnd(8, 'F')
    assert.equal(`${at[1].slice(2)}${at[1].slice(0, 2)}`.toUpperCase(), want.toUpperCase(), name)
  }
  for (const name of [...Object.values(IOS), ...Object.values(IOS_STATES)]) for (const scheme of ['light', 'dark']) assert.ok(values.ios[scheme][name], `${name} in ${scheme}`)
})

test('the shared tokens bring the app our accent, amber, green, diffs and spacing, and nothing else', () => {
  assert.deepEqual(Object.keys(tokens).sort(), ['dark', 'light', 'space'])
  const ours = ['accent', 'accentPressed', 'accentSoft', 'accentText', 'amber', 'diffAdd', 'diffDel', 'green', 'greenText', 'onAccent', 'onWarn']
  assert.deepEqual(Object.keys(tokens.light).sort(), ours)
  assert.deepEqual(Object.keys(tokens.dark).sort(), ours)
})

test('the header has no color of ours, and what scrolls goes under iOS\'s', () => {
  // Every file that can give a screen its options: App.tsx, what registers each one (src/wiring/), and the screens. Listed, so a new one is held too.
  const files = ['src/App.tsx', ...['src/wiring', 'src/screens'].flatMap(dir => readdirSync(join(app, dir), { recursive: true })
    .filter(file => /\.tsx?$/.test(file)).map(file => join(dir, file)))]
  for (const file of ['src/screens/header.tsx', 'src/wiring/stack.ts', 'src/wiring/screens/home.tsx']) assert.ok(files.includes(file), `${file} is read`)
  for (const file of files) {
    const source = read(file)
    for (const set of ['headerStyle', 'headerTintColor', 'headerTitleStyle']) assert.ok(!source.includes(set), `${file}: the header's ${set} is the system's`)
    if (file !== 'src/screens/header.tsx') assert.ok(!source.includes('headerBlurEffect'), `${file}: the header's material is header.tsx's to say`)
  }
})

const native = (OS, Version) => ({ Platform: { OS, Version }, StyleSheet: { create: styles => styles }, KeyboardAvoidingView: 'KeyboardAvoidingView' })
/// header.tsx's HEADER, as a phone on that system has it.
const headerOn = (OS, Version) => load('src/screens/header.tsx', { 'react-native': native(OS, Version) }).HEADER

test('iOS\'s header has the bars\' material before iOS 26, and is left to the system\'s glass from it', () => {
  // Rows end at a line over iOS 26's floating tab bar (ov-2217).
  // With no material, a header before iOS 26 is clear and rows show through its title.
  for (const version of ['16.4', '17.7.2', '18.7']) assert.deepEqual(headerOn('ios', version), { headerTransparent: true, headerBlurEffect: 'systemChromeMaterial' }, version)
  for (const version of ['26.0', '26.2.1', '27.0']) assert.deepEqual(headerOn('ios', version), { headerTransparent: true, scrollEdgeEffects: { bottom: 'hard' } }, version)
  assert.deepEqual(headerOn('android', 36), { headerShadowVisible: false })
})

/// How much of its foot React Native's KeyboardAvoidingView gives up, by its own source: `frame` is where it is in its
/// parent, and `screenY` the keyboard's top on the screen.
function givesUp(OS, props, frame, screenY) {
  const source = read('node_modules/react-native/Libraries/Components/Keyboard/KeyboardAvoidingView.js')
  const body = source.match(/async _relativeKeyboardHeight\([^{]*\{\n([\s\S]*?)\n  \}\n/)?.[1]
  assert.ok(body, 'KeyboardAvoidingView measures some other way now')
  const run = new Function('Platform', 'AccessibilityInfo', 'keyboardFrame', `return (async () => {${body}})()`)
  return run.call({ props, state: { bottom: 0 }, _frame: frame }, { OS }, { prefersCrossFadeTransitions: async () => false }, { screenY })
}

test('a ticket\'s message box sits on the keyboard, with the page in its place under the header', async () => {
  const PAGE = 844, KEYBOARD = 508, header = 116
  // The safe area is the view's margin, not its padding: what is in it starts at 0 of it.
  assert.match(read('node_modules/react-native-screens/common/cpp/react/renderer/components/rnscreens/RNSSafeAreaViewShadowNode.cpp'), /adjustedStyle\.setMargin\(Edge::Top, top\)/)
  for (const [OS, version] of [['ios', '18.7'], ['ios', '26.2'], ['android', 36]]) {
    const had = {
      react: { createContext: () => ({ Provider: 'Provider' }), useState: first => [first, () => {}] }, './follows': { Covered: { Provider: 'Covered' }, Covers: { Provider: 'Covers' } },
      'react-native': native(OS, version), '@react-navigation/elements': { useHeaderHeight: () => header },
      'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' },
    }
    const { SCROLLS, UnderHeader } = load('src/screens/header.tsx', had)
    const place = UnderHeader({ scrolls: SCROLLS.has('Ticket'), children: 'page' })
    // On iOS the page has the whole screen but for that margin, the tab bar's room at its foot included; Android's header is above the page.
    if (OS === 'ios') assert.deepEqual([place.type, place.props.edges, place.props.children.props], ['SafeAreaView', { top: true, bottom: true }, { of: true, children: 'page' }])
    else assert.equal(place, 'page')
    const { AboveKeyboard } = load('src/screens/above-keyboard.tsx', had)
    const { type, props } = AboveKeyboard({ children: 'page' })
    assert.equal(type, 'KeyboardAvoidingView')
    assert.equal(props.behavior, 'padding')
    const frame = { x: 0, y: 0, width: 390, height: PAGE - header }
    assert.equal(header + frame.height - await givesUp(OS, props, frame, KEYBOARD), KEYBOARD, `${OS} ${version}: the box's foot`)
    assert.equal(await givesUp(OS, props, frame, PAGE), 0, `${OS} ${version}: no keyboard`)
  }
})

test('what the app puts over a ticket is inside the box that keeps clear of the keyboard, or its message box is that far behind it', () => {
  // The line that says the runner isn't connected is Connected's, and nothing else is over a ticket (App.tsx's OFFERS).
  const { ticketScreen } = load('src/wiring/screens/ticket.tsx', {
    '../../screens/above-keyboard': { AboveKeyboard: 'AboveKeyboard' }, '../../screens/Connection': { Connected: 'Connected' }, '../../screens/TicketScreen': { TicketScreen: 'TicketScreen' },
    '../stack': { Stack: { Screen: 'Screen' } }, 
    '@farcooler/glacier-core/select/needs': { notTakenIn: () => () => '', needOf: () => () => undefined }, '@farcooler/glacier-core/select/hooks': { useGlacier: () => ({ store: {}, actions: {} }), useSelector: () => null },
    '@farcooler/glacier-core/select/landings': {}, './landings': {}, './needs': {}, '../spot-at': { SpotAt: 'SpotAt' }, react: { useState: first => [first, () => {}] },
  })
  const { props } = ticketScreen({ loaded: { words: { needs: {} } }, connection: {}, frame: {}, place: {} })
  let at = props.children({ navigation: {}, route: { key: 'k', params: { id: 't' } } })
  const nest = []
  while (at?.type) { if (typeof at.type === 'function') at = at.type(at.props); nest.push(at.type); at = at.props.children }
  assert.deepEqual(nest, ['AboveKeyboard', 'Connected', 'SpotAt', 'TicketScreen'])
  assert.doesNotMatch(read('src/App.tsx').match(/OFFERS = new Set<string>\(\[([^\]]*)\]/)[1], /Ticket/)
})

/// The screens iOS's header is drawn over, and where each is written.
const UNDER = {
  Board: ['src/shared/Board.tsx', 'Board', 'src/screens/board-kit.tsx'],
  Home: ['src/screens/Home.tsx', 'Home'], Plan: ['src/shared/Plan.tsx', 'Plan', 'src/screens/plan-kit.tsx'], Runner: ['src/screens/Runner.tsx', 'Runner'], Needs: ['src/shared/Needs.tsx', 'Needs', 'src/screens/needs-kit.tsx'],
  Landings: ['src/shared/Landings.tsx', 'Landings', 'src/screens/landings-kit.tsx'], Account: ['src/screens/Account.tsx', 'Account'],
  Device: ['src/screens/Updates.tsx', 'ThisDevice'],
}

/// What the app draws in a component outside a scroll view that the header insets, and how many of those it has.
/// Whatever this can't read counts as drawn. Let by: `BelowHeader` (a kit's Notes); a kit's Loading, and what is in
/// the middle of an empty page; and a sheet, which is over the page and its header.
function outside(source, name) {
  const file = ts.createSourceFile('x.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const functions = new Map()
  for (const at of file.statements) if (ts.isFunctionDeclaration(at) && at.name) functions.set(at.name.text, at)
  const strays = [], lists = []
  const each = (node, visit) => ts.forEachChild(node, child => { if (!ts.isFunctionLike(child)) { visit(child); each(child, visit) } })
  const component = fn => each(fn.body, node => { if (ts.isReturnStatement(node) && node.expression) draws(node.expression, fn) })
  const draws = (node, fn) => {
    const stray = () => strays.push(node.getText(file).replace(/\s+/g, ' ').slice(0, 160))
    if (ts.isParenthesizedExpression(node)) return draws(node.expression, fn)
    if (ts.isJsxExpression(node)) return node.expression && draws(node.expression, fn)
    if (ts.isJsxText(node)) return node.text.trim() ? stray() : undefined
    if (node.kind === ts.SyntaxKind.NullKeyword) return
    // Drawn where the component is used, so read there.
    if (/^(props\.)?children$/.test(node.getText(file))) return
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return node.left.getText(file) === 'WEB' ? undefined : draws(node.right, fn)
    if (ts.isConditionalExpression(node)) {
      // With nothing to keep what is over the list clear of a header, there is none: a kit on iOS has it.
      if (node.condition.getText(file) === 'kit.Over') return draws(node.whenTrue, fn)
      if (node.condition.getText(file) !== 'WEB') draws(node.whenTrue, fn)
      return draws(node.whenFalse, fn)
    }
    if (ts.isIdentifier(node)) {
      let value
      each(fn.body, at => { if (ts.isVariableDeclaration(at) && at.name.getText(file) === node.text) value = at.initializer })
      return value ? draws(value, fn) : stray()
    }
    if (ts.isJsxFragment(node)) return node.children.forEach(child => draws(child, fn))
    if (!ts.isJsxElement(node) && !ts.isJsxSelfClosingElement(node)) return stray()
    const open = ts.isJsxElement(node) ? node.openingElement : node
    const tag = open.tagName.getText(file).replace(/^props\./, '')
    if (['ScrollView', 'KeptList'].includes(tag)) return /contentInsetAdjustmentBehavior="automatic"/.test(open.getText(file)) ? lists.push(tag) : stray()
    if (tag === 'kit.List') return lists.push(tag)
    if (['BelowHeader', 'kit.Notes', 'kit.Over', 'kit.Loading', 'kit.Question'].includes(tag)) return
    if (tag === 'View' && /look\(s\.center\b|styles\.center\b/.test(open.getText(file))) return
    // An empty place's words, in the middle over the list (shared/Nothing.tsx).
    if (tag === 'Nothing' && /<Nothing over\b/.test(open.getText(file))) return
    if (functions.has(tag)) component(functions.get(tag))
    else if (!['View', 'Minutes', 'Clear'].includes(tag)) return stray()
    if (ts.isJsxElement(node)) node.children.forEach(child => draws(child, fn))
  }
  assert.ok(functions.has(name), `no ${name}`)
  component(functions.get(name))
  return { strays, lists: lists.length }
}

test('a screen under iOS\'s header draws nothing outside its scroll view, which the header insets', () => {
  const scrolls = read('src/screens/header.tsx').match(/SCROLLS[^\n]*new Set\(\[([^\]]*)\]\)/)[1]
  assert.deepEqual([...scrolls.matchAll(/'(\w+)'/g)].map(m => m[1]).sort(), Object.keys(UNDER).sort())
  for (const [screen, [file, name, kit]] of Object.entries(UNDER)) {
    assert.deepEqual(outside(read(file), name), { strays: [], lists: 1 }, screen)
    if (kit) assert.deepEqual(outside(read(kit), 'List'), { strays: [], lists: 1 }, `${screen}'s list`)
  }
  assert.deepEqual(outside(read('src/test-setup/Device.tsx'), 'Device'), { strays: [], lists: 1 }, 'the test build\'s Device')
  // What a kit's Notes, Over and Question are let by for.
  assert.match(read('src/screens/board-kit.tsx'), /headScrolls: Platform\.OS === 'ios',\n  Over: BelowHeader,/)
  assert.match(read('src/screens/needs-kit.tsx'), /needsKit: NeedsKit = \{[^}]*Notes: BelowHeader\b/)
  assert.match(read('src/screens/landings-kit.tsx'), /function Question[\s\S]*?return field === null \? <Ask [^>]*> : <Sheet open/)
})

// On iOS a symbol is a view of its own, which `textAlign` doesn't move: the owner's Duo had it at the words' left (ov-2228).
test('an empty place centers its symbol as it does its words', () => {
  const part = read('src/shared/Nothing.tsx')
  assert.match(part.match(/^  box: \{([^\n]*)/m)[1], /alignItems: 'center'/)
  // Every empty, unopened and failed place is that one part, and none draws its own.
  for (const name of ['shared/Board', 'shared/Landings', 'shared/Needs', 'shared/Plan', 'shared/Ticket', 'wiring/columns', 'faults/Held']) {
    assert.match(read(`src/${name}.tsx`), /<Nothing\b/, name)
    assert.doesNotMatch(read(`src/${name}.tsx`), /ui-empty/, name)
  }
})

test('the offer to renew a key is below iOS\'s header, and what is under it leaves the header\'s height once', () => {
  const app = read('src/App.tsx')
  const offers = [...app.match(/OFFERS = new Set<string>\(\[([^\]]*)\]/)[1].matchAll(/'(\w+)'/g)].map(m => m[1])
  for (const OS of ['ios', 'android']) {
    // React's context, as far as one element inside another needs it.
    let clear = false
    const header = load('src/screens/header.tsx', {
      'react-native': native(OS, '26.2'), 'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' },
      react: { createContext: () => ({ Provider: 'Provider' }), useContext: () => clear },
    })
    // Above the screen's own scroll view, so in no safe area of UnderHeader's.
    for (const screen of offers) assert.equal(header.UnderHeader({ scrolls: header.SCROLLS.has(screen), children: 'page' }), 'page', screen)
    const drawn = due => load('src/screens/KeyOffer.tsx', {
      'react-native': native(OS, '26.2'), './header': header, '../shared/theme': { space: {} }, '../account/renewal': { offerOf: () => due[0] ?? null }, '../notices/native': { onStanding() {}, standing: () => 'on' },
      react: { useState: value => [value, () => {}], useEffect() {}, useMemo: make => make(), useSyncExternalStore: (_, read) => read() }, '@farcooler/glacier-core/select/hooks': { useGlacier: () => ({}) },
    }).KeyOffer({ phone: { held: [] }, children: 'page' }).props.children
    for (const due of [[], [{ runner: {}, key: {} }]]) {
      const [offer, page] = drawn(due)
      // The page's place among its siblings is the same with an offer and without, so it isn't made again.
      assert.deepEqual([page.type, page.props], [header.Clear, { of: due.length > 0, children: 'page' }])
      assert.equal(offer?.type ?? null, due.length ? header.BelowHeader : null)
      clear = header.Clear(page.props).props.value
      const notes = header.BelowHeader({ children: 'notes' })
      if (OS === 'ios') assert.deepEqual([notes.type, notes.props.edges], ['SafeAreaView', { top: !due.length }])
      else assert.equal(notes, 'notes')
    }
  }
})

test('Account says which runner\'s notifications can\'t say what they are about, with the button, only while notifications are on', () => {
  const runner = { id: 'r1', label: 'studio' }
  const other = { id: 'r2', label: 'carson' }
  const phone = { account: { email: '' }, runners: [runner, other] }
  const said = (standing, above = null) => {
    const react = { useState: value => [value, () => {}], useEffect() {}, useMemo: make => make(), useRef: current => ({ current }), useCallback: made => made, useSyncExternalStore: (_, read) => read() }
    const { Account } = load('src/screens/Account.tsx', {
      'react-native': native('ios', '26.2'), react, '../shared/theme': { space: {}, useTheme: () => ({ type: {}, radius: {} }) }, '../account/native': { phoneNow: () => phone, relay: {} },
      '../account/renewal': { wordless: () => [{ runner, why: 'old', ends: 5 }, { runner: other, why: 'none', ends: null }] }, '../account/words': { saysNotices: () => null, saysWordless: (name, why, ends) => `${name}: ${why} ${ends}` },
      '../notices/native': { onStanding() {}, standing: () => standing }, '../faults/native': { faults: { items: [] } }, './header': { useCovered: () => 0 }, './going': { useGoing: () => ({}) }, './KeyOffer': { Renew: 'Renew', useOffer: (_, older) => { assert.equal(older, false); return above } },
    })
    const found = []
    const walk = node => {
      if (Array.isArray(node)) return node.forEach(walk)
      if (!node || typeof node !== 'object') return
      if (node.type === 'Renew') found.push(node.props)
      else if (node.type?.name === 'Wordless') walk(node.type(node.props))
      else walk(node.props?.children)
    }
    walk(Account({ current: 'r1', source: 'source', onRenew: 'renews' }))
    return found
  }
  const renews = { current: 'r1', source: 'source', onRenew: 'renews' }
  const carson = { id: 'account-renew-carson', runner: 'r2', words: 'carson: none null', makes: true, ...renews }
  assert.deepEqual(said('on'), [{ id: 'account-renew-studio', runner: 'r1', words: 'studio: old 5', makes: false, ...renews }, carson])
  assert.deepEqual(said('on', { runner }), [carson], 'the offer above has both reasons, so it is the only one')
  for (const standing of ['ask', 'denied', 'none', 'unknown']) assert.deepEqual(said(standing), [], standing)
  // The offer over the other screens isn't said twice there.
  assert.match(read('src/App.tsx'), /<KeyOffer phone=\{runner\.phone\} older=\{route\.name !== 'Account'\}/)
  // The app opens on the chat (ov-2243), so that offer is there too.
  assert.match(read('src/wiring/chat.tsx'), /<KeyOffer phone=\{runner\.phone\} older /)
})

test('the connection\'s line is below iOS\'s header on every screen, and what is under it leaves the header\'s height once', () => {
  for (const OS of ['ios', 'android']) {
    let clear = false, said
    const header = load('src/screens/header.tsx', {
      'react-native': native(OS, '26.2'), 'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' },
      '@react-navigation/elements': { HeaderHeightContext: 'height' },
      react: { createContext: () => ({ Provider: 'Provider' }), useContext: of => of === 'height' ? 116 : clear },
    })
    const { Connected } = load('src/screens/Connection.tsx', {
      'react-native': native(OS, '26.2'), './header': { ...header, useReadingMark() {} }, '../shared/theme': { space: {} }, '../connection': { CONNECTED: {}, lateLine: () => ({ say() {}, due: () => true }) },
      react: { createContext: value => ({ value }), useContext: of => of.value === false ? false : said, useRef: current => ({ current }), useState: make => [make(), () => {}], useReducer: () => [0, () => {}], useEffect() {} }, '@farcooler/glacier-core/select/hooks': { useSelector: () => false },
      '@react-navigation/native': { useIsFocused: () => true }, '../account/words': {}, '@farcooler/glacier-core/select/kept': { keptAt: () => null },
    })
    // Needs you or Landings; the same under the offer to renew a key; and the Board or a ticket, which UnderHeader has placed.
    for (const placed of [false, true]) for (const line of [null, 'Not connected.']) {
      clear = placed
      said = { line, waits: false }
      const [drawn, page] = Connected({ topic: 'needs', children: 'page' }).props.children
      // The page keeps its place among its siblings, so it isn't made again.
      assert.deepEqual([page.type, page.props], [header.Clear, { of: placed || line !== null, children: 'page' }])
      assert.equal(drawn?.type ?? null, line ? header.BelowHeader : null)
      if (drawn && OS === 'ios') assert.deepEqual(header.BelowHeader(drawn.props).props.edges, { top: !placed })
      clear = header.Clear(page.props).props.value
      // Landings' jump counts the header only where the list is under it.
      assert.equal(header.useCovered(), OS === 'ios' && !clear ? 116 : 0)
      if (OS === 'ios') assert.deepEqual(header.BelowHeader({ children: 'notes' }).props.edges, { top: !placed && !line })
    }
  }
})

test('what takes a failed screen\'s place is below iOS\'s header, as the screen was', () => {
  for (const OS of ['ios', 'android']) {
    const header = load('src/screens/header.tsx', { 'react-native': native(OS, '26.2'), 'react-native-screens/experimental': { SafeAreaView: 'SafeAreaView' } })
    const { Held } = load('src/faults/Held.tsx', {
      'react-native': native(OS, '26.2'), '../screens/header': header, react: { Component: class { constructor(props) { this.props = props } } },
      '../shared/theme': { space: {}, useTheme: () => ({ type: {} }) },
    })
    for (const under of [true, false]) {
      const held = new Held({ screen: 'Needs', under })
      held.state = Held.getDerivedStateFromError()
      const failed = held.render(), placed = failed.type(failed.props)
      assert.equal(placed.type, header.UnderHeader)
      assert.equal(header.UnderHeader(placed.props).type, OS === 'ios' && under ? 'SafeAreaView' : placed.props.children.type)
    }
  }
  assert.match(read('src/App.tsx'), /<Held screen=\{route\.name\}[^>]* under=\{SCROLLS\.has\(route\.name\)\}/)
})

test('that check sees Needs you\'s notes when they are put above the list with nothing to clear the header', () => {
  const bare = read('src/shared/Needs.tsx').replace('<kit.Notes>', '<>').replace('</kit.Notes>', '</>')
  const { strays } = outside(bare, 'Needs')
  // An answer refused, a question answered elsewhere, and the runners' own.
  for (const note of ['{why}', '{words.gone}', 'props.notes?.map']) assert.ok(strays.some(stray => stray.includes(note)), `${note} in ${strays.join('\n')}`)
})

// Metro looks for every ending of `.ts` before any of `.tsx`: a base `text.ts` was drawn over `text.ios.tsx` (ov-2095).
test('a file with one system\'s own beside it has their ending, or Metro takes it over them', () => {
  const files = readdirSync(join(app, 'src'), { recursive: true }).map(String)
  const own = files.filter(file => /\.(ios|android|native|web)\.tsx?$/.test(file))
  assert.ok(own.length > 10)
  for (const file of own) {
    const [, name, , ending] = file.match(/^(.*)\.(ios|android|native|web)\.(tsx?)$/)
    const other = `${name}.${ending === 'ts' ? 'tsx' : 'ts'}`
    assert.ok(!files.includes(other), `${other} beside ${file}`)
  }
})

// So with Reduce Transparency on, iOS makes everything see-through in the app solid itself. UIKit's Liquid Glass, behind the
// message box and its + (ov-2254), is one of those: `UIGlassEffect` follows Reduce Transparency and Reduce Motion itself.
test('only the system\'s own bars and glass are see-through', () => {
  const files = readdirSync(join(app, 'src'), { recursive: true }).map(String).filter(file => /\.tsx?$/.test(file) && !file.startsWith('dom/'))
  const blurs = files.filter(file => /BlurEffect:|BlurView|GlassView|backdropFilter|expo-blur|expo-glass/.test(read(join('src', file))))
  assert.deepEqual(blurs.sort(), ['screens/glass.ios.tsx', 'screens/header.tsx', 'wiring/tabs.tsx'])
  assert.doesNotMatch(read('package.json'), /blur/)
})

test('every size on iOS is a text style of iOS\'s, and the screens draw with the Text that says so', () => {
  const ramp = new Set([...read('src/shared/text.ios.tsx').matchAll(/(\d+): '/g)].map(m => Number(m[1])))
  for (const [name, type] of Object.entries(apple(true, 'x').type)) assert.ok(ramp.has(type.fontSize), `${name}: iOS has no style of ${type.fontSize}`)
  for (const dir of ['src/shared', 'src/screens', 'src/faults']) {
    for (const file of readdirSync(join(app, dir)).filter(f => /\.tsx?$/.test(f) && !f.startsWith('text.'))) {
      const from = read(join(dir, file)).match(/import \{([^}]*)\} from 'react-native'/)?.[1] ?? ''
      assert.ok(!from.split(',').some(name => name.trim() === 'Text'), `${dir}/${file} draws with React Native's own Text`)
      assert.ok(!/allowFontScaling=\{false\}/.test(read(join(dir, file))), `${dir}/${file} holds its text still`)
    }
  }
})
