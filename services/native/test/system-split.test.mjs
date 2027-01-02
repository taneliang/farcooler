// The app's columns in the system's split view (ov-2285), with no Mac: which devices have it, and that every iOS build
// compiles it. What the app does in one is scripts/nav-walk.mjs's to walk, on a build with a stand-in for UIKit's
// (test/split/app-metro.config.js). What UIKit does is native.yml's `split_view` run to show.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { load } from './load.mjs'

const app = resolve(import.meta.dirname, '..'), require = createRequire(import.meta.url)
const read = file => readFileSync(join(app, file), 'utf8')

const [COVER, INNER, TURNED] = [[466, 678], [669, 951], [951, 669]].map(([width, height]) => ({ width, height }))
const both = (Platform, screen = { width: 402, height: 874 }, SplitColumn = 'SplitColumn', systemColumns = false, splitsFront = true) => load('src/screens/split.ts', {
  'react-native': { Platform: { OS: 'ios', Version: '26.2', ...Platform }, Dimensions: { get: of => of === 'screen' ? screen : assert.fail(of) } }, '../../modules/fc-device/split-column': { SplitColumn, splitsFront }, '../test-setup/columns': { systemColumns },
})
const on = (...of) => both(...of).SPLIT

test('the Mac and iPhone Duo have the system\'s split view, and no iPad, phone, Android, web or older iOS has', () => {
  // No picture shows it on an iPad, whose screen is as square as the Duo's: every size there is, both ways up.
  for (const [width, height] of [[744, 1133], [820, 1180], [834, 1210], [1032, 1376], [1376, 1032]]) assert.equal(on({ isPad: true }, { width, height }), false, `iPad ${width}`)
  // One that a test build's launch asks it of has it, and nothing else does.
  assert.ok(on({ isPad: true }, { width: 1376, height: 1032 }, 'SplitColumn', true))
  assert.equal(on({}, undefined, 'SplitColumn', true), false)
  assert.ok(on({ isMacCatalyst: true }, { width: 1920, height: 1080 }))
  // Known while it is folded too, so that opening it makes nothing again.
  for (const screen of [COVER, INNER, TURNED]) assert.ok(on({}, screen), JSON.stringify(screen))
  // The widest of the others: iPhone SE, 16 Pro Max, and one on its side.
  for (const [width, height] of [[375, 667], [440, 956], [956, 440]]) assert.equal(on({}, { width, height }), false)
  assert.equal(on({ Version: '18.6' }, INNER), false)
  assert.equal(on({ OS: 'android', Version: 36 }, INNER), false)
  assert.equal(on({ OS: 'web', Version: undefined }, INNER), false)
  // react-native-screens built without it: a view that isn't there is a crash.
  assert.equal(on({}, INNER, null), false)
})

test('Workspaces beside the chat is the system\'s too on the Mac and iPhone Duo, in a build that can hold it, and nowhere else', () => {
  const front = (...of) => both(...of).SPLIT_FRONT
  assert.ok(front({ isMacCatalyst: true }, { width: 1920, height: 1080 }))
  for (const screen of [COVER, INNER, TURNED]) assert.ok(front({}, screen), JSON.stringify(screen))
  // An iPad keeps ours, even where a test build asks for the lists' columns.
  for (const asked of [false, true]) assert.equal(front({ isPad: true }, { width: 1376, height: 1032 }, 'SplitColumn', asked), false)
  assert.equal(front({}, { width: 440, height: 956 }), false)
  for (const Platform of [{ Version: '18.6' }, { OS: 'android', Version: 36 }, { OS: 'web', Version: undefined }]) assert.equal(front(Platform, INNER), false)
  // This JavaScript as an update to an app from before it: no swipe back and no button, so ours stay.
  assert.equal(front({}, INNER, 'SplitColumn', false, false), false)
})

test('the split view round Workspaces and the chat has a controller of its own, and what it is told has its name in Swift', () => {
  const made = read('src/wiring/split-front.tsx'), swift = read('modules/fc-device/ios/FcDeviceModule.swift')
  assert.match(made, /<ScreenContainer[^>]*>\s*<Screen activityState=\{2\}[^>]*>\s*<Split\.Host /)
  for (const prop of ['two', 'foot', 'fold', 'bar', 'back', 'keys', 'turns']) assert.match(swift, new RegExp(`Prop\\("${prop}"\\)`), prop)
  assert.match(swift, /Events\("onSwipe"\)/)
  assert.match(swift, /Constant\("splitsFront"\)/)
  // The events and the two modes it goes by are the library's.
  const library = file => read(`node_modules/react-native-screens/${file}`), host = library('src/components/gamma/split/SplitHost.types.ts'), column = library('src/components/gamma/split/SplitScreen.types.ts')
  for (const name of ['onDisplayModeWillChange', 'onExpand', 'topColumnForCollapsing', 'presentsWithGesture', 'displayModeButtonVisibility', "'secondaryOnly'", "'oneBesideSecondary'"]) assert.ok(host.includes(name), name)
  assert.ok(column.includes('onDidAppear'))
})

test('every iOS build compiles react-native-screens with its split view', () => {
  const { split } = require('../split-plugin.js')
  const once = split('target \'FarCooler\' do\nend\n')
  assert.match(once, /^ENV\['RNS_GAMMA_ENABLED'\] = '1'[^\n]*\ntarget /, 'before any podspec is read')
  assert.equal(split(once), once)
  assert.ok(JSON.parse(read('app.json')).expo.plugins.includes('./split-plugin'))
  assert.deepEqual(JSON.parse(read('package.json')).expo.autolinking.ios.buildFromSource, ['RNScreens'], 'Expo\'s ready-made copy has none')
  // The names that the build goes by are the library's.
  assert.match(read('node_modules/react-native-screens/RNScreens.podspec'), /ENV\['RNS_GAMMA_ENABLED'\] == '1'/)
  assert.match(read('node_modules/react-native-screens/ios/gamma/split/RNSSplitHostComponentView.mm'), /@implementation RNSSplitHostComponentView\b/)
  assert.match(read('modules/fc-device/ios/FcDeviceModule.swift'), /NSClassFromString\("RNSSplitHostComponentView"\)/)
})

test('what gives a tab\'s split view its columns, widths and display mode goes by names that the library has', () => {
  // With another version, look again whether it is still needed: SplitColumn.swift's SplitSeat says why it is.
  const seat = read('modules/fc-device/ios/SplitColumn.swift').split('class SplitSeat')[1], library = file => read(`node_modules/react-native-screens/ios/${file}`)
  assert.deepEqual([...seat.matchAll(/tell\("(\w+)"\)/g)].map(([, name]) => name), ['setNeedsUpdateOfChildViewControllers', 'reactMountingTransactionDidMount'])
  assert.match(library('gamma/split/RNSSplitHostController.h'), /^- \(void\)setNeedsUpdateOfChildViewControllers;/m)
  // The second does both, the columns first: some of how it looks is the columns' own.
  const [, does] = /^- \(void\)reactMountingTransactionDidMount\n\{\n([^}]*)\}/m.exec(library('gamma/split/RNSSplitHostController.mm'))
  assert.deepEqual([...does.matchAll(/\[self (\w+)\]/g)].map(([, name]) => name), ['updateChildViewControllersIfNeeded', 'updateSplitAppearanceIfNeeded', 'validateSplitViewHierarchy'])
})
