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

import { appLayoutOf, edgesOf, layoutOf, NAV_WIDTH, narrowPage, systemEdgesOf } from '@farcooler/glacier-core/select/layout'

const DUO = { folded: [466, 678], foldedSide: [678, 466], open: [669, 951], openSide: [951, 669], half: [475, 669] }
const COLUMN = 84
const COLUMNS = [0, 44, 62, COLUMN, 100]
const even = { left: 0, right: 0, bottom: 0 }

/// The app in a window with the system's edges: the room for the page's and the pane's words, in points.
function drawn([width, height], insets) {
  const layout = appLayoutOf(width, height, insets), edges = edgesOf(layout, insets)
  const nav = layout.nav === 'tabs' ? 0 : NAV_WIDTH[layout.nav] + insets.left
  const pane = layout.dock === null ? 0 : layout.dock + edges.pane.grow
  return {
    layout,
    page: width - nav - pane - edges.page.left - edges.page.right,
    pane: layout.dock === null ? null : pane - edges.pane.left - edges.pane.right,
  }
}
const columns = size => COLUMNS.flatMap(wide => [{ left: 0, right: wide }, { left: wide, right: 0 }]).map(insets => ({ insets, ...drawn(size, insets) }))

test('iPhone Duo open: the orchestrator is beside the page, upright and on its side, whichever side has the status bar', () => {
  for (const { insets, layout, page, pane } of columns(DUO.open)) {
    const wide = insets.left + insets.right, dock = wide > 49 ? 280 : 300
    assert.deepEqual([layout.nav, page, pane], ['tabs', 669 - wide - dock, dock], JSON.stringify(insets))
    assert.ok(page >= 280)
    assert.equal(narrowPage(layout, 'docked'), true)
  }
  for (const { insets, layout, page, pane } of columns(DUO.openSide)) {
    assert.deepEqual([layout.nav, page, pane], ['rail', 951 - insets.left - insets.right - 72 - 340, 340], JSON.stringify(insets))
  }
})

test('iPhone Duo folded, and half of its open display, is a phone', () => {
  for (const { layout } of [...columns(DUO.folded), ...columns(DUO.half)]) assert.deepEqual([layout.nav, layout.dock], ['tabs', null])
  for (const { layout } of columns(DUO.foldedSide)) assert.deepEqual([layout.nav, layout.dock], ['rail', null])
})

test('each side keeps its own inset, once, on the box at that edge', () => {
  const insets = { left: 11, right: COLUMN, bottom: 21 }, over = COLUMN - 11
  const at = ([width, height]) => edgesOf(appLayoutOf(width, height, insets), insets)
  // Tabs at the foot: the page, or the orchestrator over it, has both sides.
  assert.deepEqual(at(DUO.folded), { page: { left: 11, right: COLUMN, bottom: 0 }, pane: { left: 11, right: COLUMN, grow: 0 } })
  // The rail has the left (AppNav adds it to its width).
  assert.deepEqual(at(DUO.foldedSide), { page: { left: 0, right: COLUMN, bottom: 21 }, pane: { left: 0, right: COLUMN, grow: 0 } })
  // Docked, the pane has the right, and is wider by what that side has over the left.
  assert.deepEqual(at(DUO.open), { page: { left: 11, right: 0, bottom: 0 }, pane: { left: 0, right: COLUMN, grow: over } })
  assert.deepEqual(at(DUO.openSide), { page: { left: 0, right: 0, bottom: 21 }, pane: { left: 0, right: COLUMN, grow: over } })
})

test('with the system\'s bars, iPhone Duo\'s side bar is at its column, and the docked pane is clear of the edge it is at', () => {
  const at = (size, insets) => systemEdgesOf(appLayoutOf(...size, insets), insets)
  const page = { left: 0, right: 0, bottom: 0 }
  for (const size of [DUO.open, DUO.openSide]) {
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

test('no iPhone or iPad changed: even insets take no width from the bands', () => {
  // iPhones and iPads, upright, from ov-1910 §2; on its side an iPhone has the same inset at both ends.
  for (const [short, tall] of [[393, 852], [402, 874], [420, 912], [440, 956], [744, 1133], [820, 1180], [834, 1210], [1024, 1366], [1032, 1376]]) {
    assert.equal(appLayoutOf(short, tall, even), layoutOf(short, tall))
    for (const inset of [0, 59, 68]) assert.equal(appLayoutOf(tall, short, { left: inset, right: inset }), layoutOf(tall, short))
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
