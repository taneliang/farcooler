// The app's layout by its window and the system's edges (ov-2098): iPhone Duo
// folded, open and in Split View, and that no other device's layout moved.
//
// The displays are App Store Connect's screenshot sizes at 3x: 2007 x 2853 and 1398 x 2034 pixels
// (https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/),
// and iosref.com/res gives the same points. ov-2098's third-party 626 x 890 was wrong.
// The system's column at one side: Safari 27.1 has 382 of the outer display's 466 points, and 594 of its 678
// (https://webkit.org/blog/18486/webkit-features-for-safari-27-1/), so 84. For an app on the inner display no page
// says, so none to 100 is tried. Half in Split View is half the width: Safari has 385 of that 475.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { appLayoutOf, BESIDE, besideOf, columnsOf, edgesOf, layoutOf, NAV_WIDTH } from '@farcooler/glacier-core/select/layout'

const DUO = { folded: [466, 678], foldedSide: [678, 466], open: [669, 951], openSide: [951, 669], half: [475, 669] }
const COLUMN = 84
const COLUMNS = [0, 44, 62, COLUMN, 100]
const even = { left: 0, right: 0, bottom: 0 }

/// The app in a window with the system's edges, in points.
function drawn([width, height], insets) {
  const layout = appLayoutOf(width, height, insets), edges = edgesOf(layout, insets)
  const nav = layout.nav === 'tabs' ? 0 : NAV_WIDTH[layout.nav] + insets.left
  /// The page's own room, which the two columns share where it has them (ov-2216).
  return { layout, room: width - nav - edges.left - edges.right }
}
const columns = size => COLUMNS.flatMap(wide => [{ left: 0, right: wide }, { left: wide, right: 0 }]).map(insets => ({ insets, ...drawn(size, insets) }))

test('iPhone Duo open has two columns, upright and on its side, whichever side has the status bar', () => {
  for (const { insets, layout, room } of columns(DUO.open)) {
    const wide = insets.left + insets.right, list = wide > 49 ? 280 : 300
    assert.deepEqual([layout.nav, layout.list, room], ['tabs', list, 669 - wide], JSON.stringify(insets))
    assert.ok(room - list >= 280)
  }
  for (const { insets, layout, room } of columns(DUO.openSide)) {
    assert.deepEqual([layout.nav, layout.list, room], ['rail', 320, 951 - insets.left - insets.right - 72], JSON.stringify(insets))
  }
})

test('iPhone Duo folded, and half of its open display, is a phone', () => {
  for (const { layout } of [...columns(DUO.folded), ...columns(DUO.half)]) assert.deepEqual([layout.nav, layout.list], ['tabs', undefined])
  for (const { layout } of columns(DUO.foldedSide)) assert.deepEqual([layout.nav, layout.list], ['rail', undefined])
})

test('each side keeps its own inset, once', () => {
  const insets = { left: 11, right: COLUMN, bottom: 21 }
  const at = ([width, height]) => edgesOf(appLayoutOf(width, height, insets), insets)
  // Tabs at the foot have that edge. A rail has the left, which AppNav adds to its width.
  assert.deepEqual([DUO.folded, DUO.open].map(at), [{ left: 11, right: COLUMN, bottom: 0 }, { left: 11, right: COLUMN, bottom: 0 }])
  assert.deepEqual([DUO.foldedSide, DUO.openSide, [1200, 800]].map(at), Array(3).fill({ left: 0, right: COLUMN, bottom: 21 }))
})

test('every window with room for two columns has them, and the orchestrator in none', () => {
  const sizes = [[393, 852], [440, 956], [744, 1133], [820, 1180], [834, 1210], [1024, 1366], [1032, 1376], DUO.open]
  for (const [short, tall] of sizes) for (const [width, height] of [[short, tall], [tall, short]]) for (const inset of [0, 59]) {
    const layout = appLayoutOf(width, height, { left: inset, right: inset }), was = layoutOf(width, height)
    assert.equal(layout.dock, null, `${width} x ${height}`)
    assert.equal(layout.list !== undefined, Math.min(width, height) >= 620, `${width} x ${height}`)
    // The navigation is where the web has it.
    if (layout.list === undefined || short >= 744) assert.equal(layout.nav, was.nav)
  }
})

/// The chat's own column (ov-2273) in a window: what the navigation is, the list, the item and the chat; null without one.
const beside = (width, height, more = {}, insets = even) => {
  const found = besideOf(appLayoutOf(width, height, insets, more.mac), width, insets, more)
  if (!found) return null
  const { layout: { nav, list }, chat } = found, taken = more.nav == null ? NAV_WIDTH[nav] : Math.max(NAV_WIDTH.rail, more.nav)
  return [nav, list, width - insets.left - insets.right - taken - list - chat, chat]
}

test('the chat has a column of its own in a large Mac window with its sidebar', () => {
  assert.deepEqual(beside(1440, 900, { mac: true }), ['full', 320, 508, 380])
  assert.deepEqual(beside(1920, 1000, { mac: true }), ['full', 400, 908, 380])
  // The first that has room, and the one under it. A Mac's sidebar isn't folded to make some.
  assert.deepEqual(beside(1392, 900, { mac: true }), ['full', 320, 480, 360])
  for (const width of [480, 760, 1099, 1280, 1391]) assert.equal(beside(width, 900, { mac: true }), null, `${width}`)
  // By what the sidebar takes, once it has said: a wider one needs more, and hidden it leaves room in a smaller window.
  assert.equal(beside(1440, 900, { mac: true, nav: 300 }), null)
  assert.deepEqual(beside(1460, 900, { mac: true, nav: 300 }), ['full', 320, 480, 360])
  assert.deepEqual(beside(1280, 800, { mac: true, nav: 0 }), ['rail', 320, 508, 380])
})

test('the chat has a column of its own on a 13-inch iPad on its side, with its navigation folded to icons', () => {
  for (const width of [1376, 1366]) {
    const [nav, list, item, chat] = beside(width, 1032)
    assert.deepEqual([nav, list, chat], ['rail', 400, 380])
    assert.ok(item >= BESIDE.item)
    // The system's bar at the top takes nothing at the side, and its sidebar, opened, too much.
    assert.deepEqual(beside(width, 1032, { nav: 0 }), [nav, list, item, chat])
    assert.equal(beside(width, 1032, { nav: 260 }), null)
  }
})

test('an Android tablet on its side has it too, by the same room', () => {
  for (const width of [1280, 1366]) {
    const [nav, list, item, chat] = beside(width, 800)
    assert.deepEqual([nav, list, chat], ['rail', width === 1280 ? 320 : 400, 380])
    assert.ok(item >= BESIDE.item)
  }
})

test('an 11-inch iPad, an iPad upright or sharing its screen, and the Duo have the chat over the lists', () => {
  const sizes = {
    '11-inch': [[834, 1210], [1210, 834], [834, 1194], [1194, 834], [820, 1180], [1180, 820]], upright: [[1032, 1376], [1024, 1366]],
    sharing: [[683, 1032], [917, 1032], [981, 1032], [507, 820], [375, 1032]], Duo: Object.values(DUO),
  }
  for (const [name, all] of Object.entries(sizes)) for (const [width, height] of all) for (const nav of [null, 0]) assert.equal(beside(width, height, { nav }), null, `${name}, ${width} x ${height}`)
  // Nor a window as wide as you like that is too short for two columns.
  assert.equal(beside(1400, 460), null)
})

test('wherever the chat has its column, every other has its least', () => {
  for (let width = 600; width <= 2600; width += 7) for (const mac of [false, true]) for (const nav of [null, 0, 72, 220, 320]) {
    const found = beside(width, 900, { mac, nav })
    if (!found) { assert.ok(width < NAV_WIDTH.rail + 1160 || (nav ?? 0) + 1160 > width || (mac && nav === null && width < 1392), `${width}, ${mac}, ${nav}`); continue }
    const [, list, item, chat] = found
    assert.ok([BESIDE.list, BESIDE.wide].includes(list) && item >= BESIDE.item && chat >= BESIDE.chat && chat <= BESIDE.most, `${width}: ${found}`)
  }
})

test('the web still docks its orchestrator on a wide window', () => {
  assert.deepEqual([layoutOf(743, 900).dock, layoutOf(744, 900).dock, layoutOf(1440, 900).dock !== null], [null, 340, true])
})

test('two columns start at 620 wide and 744 tall, and give the tabs at the foot way to the rail at 744 wide', () => {
  const at = (width, height) => { const { nav, list } = appLayoutOf(width, height, even); return [nav, list] }
  assert.deepEqual(at(619, 900), ['tabs', undefined])
  assert.deepEqual(at(620, 743), ['tabs', undefined])
  assert.deepEqual(at(620, 744), ['tabs', 300])
  assert.deepEqual(at(743, 1133), ['tabs', 300])
  assert.deepEqual(at(744, 1133), ['rail', 320])
  // The same object for every such size, so a window being dragged draws only at an edge.
  assert.equal(appLayoutOf(620, 900, even), appLayoutOf(700, 1000, even))
})

test('a Mac\'s window has two columns from 760 wide, and one under it, however tall it is', () => {
  const at = (width, height) => { const { nav, list } = appLayoutOf(width, height, even, true); return [nav, list] }
  for (const height of [600, 760, 1000]) {
    for (const width of [480, 600, 620, 700, 744, 759]) assert.deepEqual(at(width, height), ['tabs', undefined], `${width} x ${height}`)
    for (const width of [760, 900]) assert.deepEqual(at(width, height), ['rail', 320], `${width} x ${height}`)
    assert.equal(at(1280, height)[1], 400)
  }
  // An iPad's window, and the Duo's, are as they were.
  assert.equal(appLayoutOf(744, 1133, even).list, 320)
  assert.equal(appLayoutOf(669, 951, even).list, 300)
})

test('two columns part at a fold that runs down the window, keep to the layout while it is flat, and stack over one that runs across it once folded', () => {
  const side = { left: 0, width: 867, height: 648 }, down = { x: 465, y: 0, width: 20, height: 669 }
  assert.deepEqual(columnsOf(320, side, { ...down, active: true }), { list: 465, gap: 20, stack: null })
  // The owner's Duo, flat: not halves (ov-2272). The list is what it would be with no fold, and the item has the rest.
  assert.deepEqual(columnsOf(320, side, { ...down, x: 455.5, width: 40, active: false }), { list: 320, gap: 0, stack: null })
  assert.deepEqual(columnsOf(320, { left: 84, width: 867, height: 648 }, { ...down, active: false }), { list: 320, gap: 0, stack: null })
  // The system's column at the left takes it from the list.
  assert.deepEqual(columnsOf(320, { left: 84, width: 867, height: 648 }, { ...down, active: true }), { list: 381, gap: 20, stack: null })
  // No fold, or one too near an edge: the layout's own.
  assert.deepEqual(columnsOf(320, side, null), { list: 320, gap: 0, stack: null })
  assert.deepEqual(columnsOf(320, side, { ...down, x: 200, active: true }), { list: 320, gap: 0, stack: null })
  const upright = { left: 0, width: 669, height: 900 }, across = { x: 0, y: 465, width: 669, height: 20 }
  assert.deepEqual(columnsOf(300, upright, { ...across, active: false }), { list: 300, gap: 0, stack: null })
  assert.deepEqual(columnsOf(300, upright, { ...across, active: true }), { list: 669, gap: 0, stack: { top: 465, gap: 20 } })
  // A list never has more than half.
  assert.equal(columnsOf(300, { left: 0, width: 561, height: 900 }, null).list, 280)
})
