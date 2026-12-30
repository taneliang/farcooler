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

import { appLayoutOf, columnsOf, edgesOf, layoutOf, NAV_WIDTH, narrowPage, systemEdgesOf } from '@farcooler/glacier-core/select/layout'

const DUO = { folded: [466, 678], foldedSide: [678, 466], open: [669, 951], openSide: [951, 669], half: [475, 669] }
const COLUMN = 84
const COLUMNS = [0, 44, 62, COLUMN, 100]
const even = { left: 0, right: 0, bottom: 0 }

/// The app in a window with the system's edges, in points.
function drawn([width, height], insets) {
  const layout = appLayoutOf(width, height, insets), edges = edgesOf(layout, insets)
  const nav = layout.nav === 'tabs' ? 0 : NAV_WIDTH[layout.nav] + insets.left
  const pane = layout.dock === null || layout.list !== undefined ? 0 : layout.dock + edges.pane.grow
  return {
    layout,
    /// The page's own room, which the two columns share where it has them (ov-2216).
    room: width - nav - pane - edges.page.left - edges.page.right,
  }
}
const columns = size => COLUMNS.flatMap(wide => [{ left: 0, right: wide }, { left: wide, right: 0 }]).map(insets => ({ insets, ...drawn(size, insets) }))

test('iPhone Duo open has two columns, upright and on its side, whichever side has the status bar', () => {
  for (const { insets, layout, room } of columns(DUO.open)) {
    const wide = insets.left + insets.right, list = wide > 49 ? 280 : 300
    assert.deepEqual([layout.nav, layout.list, room], ['tabs', list, 669 - wide], JSON.stringify(insets))
    assert.ok(room - list >= 280)
    assert.equal(narrowPage(layout, 'docked'), true)
  }
  for (const { insets, layout, room } of columns(DUO.openSide)) {
    assert.deepEqual([layout.nav, layout.list, room], ['rail', 320, 951 - insets.left - insets.right - 72], JSON.stringify(insets))
  }
})

test('iPhone Duo folded, and half of its open display, is a phone', () => {
  for (const { layout } of [...columns(DUO.folded), ...columns(DUO.half)]) assert.deepEqual([layout.nav, layout.dock, layout.list], ['tabs', null, undefined])
  for (const { layout } of columns(DUO.foldedSide)) assert.deepEqual([layout.nav, layout.dock, layout.list], ['rail', null, undefined])
})

test('each side keeps its own inset, once, on the box at that edge', () => {
  const insets = { left: 11, right: COLUMN, bottom: 21 }, over = COLUMN - 11, column = { left: 0, right: COLUMN, grow: 0 }
  const at = ([width, height]) => edgesOf(appLayoutOf(width, height, insets), insets)
  // Tabs at the foot: the page, or the orchestrator over it, has both sides.
  assert.deepEqual(at(DUO.folded), { page: { left: 11, right: COLUMN, bottom: 0 }, pane: { left: 11, right: COLUMN, grow: 0 } })
  // The rail has the left (AppNav adds it to its width).
  assert.deepEqual(at(DUO.foldedSide), { page: { left: 0, right: COLUMN, bottom: 21 }, pane: { left: 0, right: COLUMN, grow: 0 } })
  // Two columns are the page's, which has both sides.
  assert.deepEqual(at(DUO.open), { page: { left: 11, right: COLUMN, bottom: 0 }, pane: { ...column, left: 11 } })
  assert.deepEqual(at(DUO.openSide), { page: { left: 0, right: COLUMN, bottom: 21 }, pane: column })
  // Docked beside a whole page, the pane has the right, and is wider by what that side has over the left.
  assert.deepEqual(at([1200, 800]), { page: { left: 0, right: 0, bottom: 21 }, pane: { left: 0, right: COLUMN, grow: over } })
})

test('with the system\'s bars, iPhone Duo\'s side bar is at its column, and the docked pane is clear of the edge it is at', () => {
  const at = (size, insets) => systemEdgesOf(appLayoutOf(...size, insets), insets)
  const page = { left: 0, right: 0, bottom: 0 }
  // Both columns are in the page, whose bars reach the window's sides.
  for (const size of [DUO.open, DUO.openSide]) for (const right of COLUMNS) assert.deepEqual(at(size, { left: 0, right, bottom: 21 }), { page, pane: { left: 0, right: 0, grow: 0 } })
  for (const size of [[1200, 800]]) {
    for (const wide of COLUMNS.filter(wide => wide > 0)) {
      // The column on the right: the pane is on the left, and leaves that side's inset. And the other way round.
      assert.deepEqual(at(size, { left: 0, right: wide, bottom: 21 }), { page, pane: { left: 0, right: 0, grow: 0 }, paneFirst: true })
      assert.deepEqual(at(size, { left: 11, right: wide, bottom: 21 }), { page, pane: { left: 11, right: 0, grow: 0 }, paneFirst: true })
      assert.deepEqual(at(size, { left: wide, right: 0, bottom: 21 }), { page, pane: { left: 0, right: 0, grow: 0 } })
      assert.deepEqual(at(size, { left: wide, right: 11, bottom: 21 }), { page, pane: { left: 0, right: 11, grow: 0 } })
    }
    // With no column the pane is where it is on an iPad.
    assert.deepEqual(at(size, even), { page, pane: { left: 0, right: 0, grow: 0 } })
  }
  // On its side an iPhone has the same inset at both ends, and the pane its own.
  assert.deepEqual(at([874, 402], { left: 62, right: 62, bottom: 20 }), { page, pane: { left: 0, right: 62, grow: 0 } })
  // Folded there is no pane beside the page: the bars leave the room, and it is laid in that.
  assert.deepEqual(at(DUO.folded, { left: 0, right: COLUMN, bottom: 21 }), { page, pane: { left: 0, right: 0, grow: 0 } })
})

test('no iPhone changed, nor an iPad from 1000 wide: a smaller one has the same bands, and two columns', () => {
  // iPhones and iPads, upright, from ov-1910 §2; on its side an iPhone has the same inset at both ends.
  for (const [short, tall] of [[393, 852], [402, 874], [420, 912], [440, 956], [744, 1133], [820, 1180], [834, 1210], [1024, 1366], [1032, 1376]]) {
    for (const [size, inset] of [[[short, tall], 0], ...[0, 59, 68].map(inset => [[tall, short], inset])]) {
      const layout = appLayoutOf(...size, { left: inset, right: inset }), was = layoutOf(...size)
      if (short < 744 || !was.tight) assert.equal(layout, was)
      else assert.deepEqual(layout, { ...was, list: 320 }, String(size))
    }
    assert.equal(edgesOf(appLayoutOf(tall, short, { left: 59, right: 59 }), { left: 59, right: 59, bottom: 21 }).pane.grow, 0)
  }
})

test('the upright dock starts at 620 wide and 744 tall, and gives way to the rail at 744 wide', () => {
  const dock = (width, height) => { const { nav, dock } = appLayoutOf(width, height, even); return [nav, dock] }
  assert.deepEqual(dock(619, 900), ['tabs', null])
  assert.deepEqual(dock(620, 743), ['tabs', null])
  assert.deepEqual(dock(620, 744), ['tabs', 300])
  assert.deepEqual(dock(743, 1133), ['tabs', 300])
  assert.deepEqual(dock(744, 1133), ['rail', 340])
  // The same object for every such size, so a window being dragged draws only at an edge.
  assert.equal(appLayoutOf(620, 900, even), appLayoutOf(700, 1000, even))
})

test('two columns part at a fold that runs down the window, and meet on its middle while it is flat, and stack over one that runs across it once folded', () => {
  const side = { left: 0, width: 867, height: 648 }, down = { x: 465, y: 0, width: 20, height: 669 }
  assert.deepEqual(columnsOf(320, side, { ...down, active: true }), { list: 465, gap: 20, stack: null })
  // The owner's Duo, flat: the conversation had all of the region on one side of it (ov-2228).
  assert.deepEqual(columnsOf(320, side, { ...down, x: 455.5, width: 40, active: false }), { list: 475.5, gap: 0, stack: null })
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
