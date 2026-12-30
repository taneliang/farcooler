/// The app's one frame with the system's own bars in it (ov-2091, from
/// ov-2088's TabFrame): the tabs in the page (tabs.tsx), and the orchestrator
/// docked beside them, or laid in the room the bars leave on its own tab.
/// Either way it is the one pane, in one place in the tree, so neither a tab nor
/// a turn makes it again: its words, the line being read and what is typed
/// stay, with nothing to restore.
///
/// With two columns (ov-2216, columns.tsx) the tabs have the whole window, and the pane is laid over the second column
/// while nothing is open there, under a header of the system's like the list's (ov-2228).

import { NavigationContainer, type LinkingOptions, type Theme as Colors } from '@react-navigation/native'
import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { Platform, type LayoutRectangle } from 'react-native'

import { columnsOf, NAV_WIDTH, sideColumn } from '@farcooler/glacier-core/select/layout'
import { Clear, HEAD } from '../screens/header'
import { Frame, PaneTab } from '../shared/Frame'
import { ColumnsHere } from './columns'
import type { useFrame } from './frame'
import { navOf } from './nav'
import { Pane } from './pane'
import type { Tabs, usePlace } from './place'
import { SYSTEM_BAR } from './tab-navigator'
import { AppTabs, type TabPages, type TabWords } from './tabs'

export type PageLayout = Parameters<typeof AppTabs>[0]['pageLayout']

export function Shell({ frame, place, words, colors, linking, pages, pageLayout, space, after, children, onReady, onLeave }: {
  frame: ReturnType<typeof useFrame>
  place: ReturnType<typeof usePlace>
  words: TabWords & { page: string; pane: string }
  colors: Colors
  linking?: LinkingOptions<Tabs>
  pages: TabPages
  pageLayout?: PageLayout
  /// The workspace's name, for the pane's head.
  space: ReactNode
  /// The conversation.
  children: ReactNode
  onReady?(): void
  /// Drawn after everything, and told the room the bars leave the orchestrator.
  after?(room: LayoutRectangle | null): ReactNode
  /// A press on the bar, the system's or ours.
  onLeave(): void
}): ReactNode {
  const { layout, dock, edges, headHeight, width, height, insets, fold } = frame
  const [room, setRoom] = useState<LayoutRectangle | null>(null)
  const onRoom = useCallback((now: LayoutRectangle) => setRoom(was => was && same(was, now) ? was : now), [])
  const docked = dock !== null
  /// What the bars leave of a tab for two columns, as it last said, and the window it said it of: until a turned one has, it is reckoned.
  const [free, setFree] = useState<{ of: string; room: LayoutRectangle } | null>(null)
  const size = `${width} ${height}`
  const onFree = useCallback((now: LayoutRectangle) => setFree(was => was?.of === size && same(was.room, now) ? was : { of: size, room: now }), [size])
  // Our own navigation is beside the tabs, or under them, and the frame has left the system's edges: iOS's are in the tab.
  const side = Platform.OS === 'ios' || layout.nav === 'tabs' ? 0 : NAV_WIDTH[layout.nav] + insets.left
  const inside = useMemo((): LayoutRectangle => free?.of === size ? free.room
    : Platform.OS === 'ios' ? { x: insets.left, y: insets.top, width: width - insets.left - insets.right, height: height - insets.top - insets.bottom }
      : { x: 0, y: 0, width: width - side - edges.page.left - edges.page.right, height }, [free, size, insets, width, height, side, edges])
  const start = side + edges.page.left
  const columns = useMemo(() => layout.list === undefined ? null : columnsOf(layout.list, { left: start + inside.x, width: inside.width, height: inside.y + inside.height }, fold), [layout, start, inside, fold])
  /// Where the second column's header ends, as it last said, and the window it said it of. Until then it is reckoned.
  const [head, setHead] = useState<{ of: string; end: number } | null>(null)
  const onHead = useCallback((end: number) => setHead(was => was?.of === size && was.end === end ? was : { of: size, end }), [size])
  const under = head?.of === size ? head.end : Platform.OS === 'ios' ? inside.y + HEAD : headHeight || insets.top + HEAD
  const here = useMemo(() => columns && { columns, left: inside.x, orchestrator: words.orchestrator, size, onHead }, [columns, inside, words.orchestrator, size, onHead])
  const second = columns && (columns.stack ? { left: edges.page.left + inside.x, top: under, width: inside.width, height: columns.stack.top - under }
    : { left: edges.page.left + inside.x + columns.list + columns.gap, top: under, width: inside.width - columns.list - columns.gap, height: inside.y + inside.height - under })
  // Android's own bar can't lose the orchestrator's tab while that is docked, on an open foldable with its tabs at the foot either.
  const ours = SYSTEM_BAR && Platform.OS !== 'ios' && (docked || layout.nav !== 'tabs')
  const over = second ? second : SYSTEM_BAR ? room && { left: room.x + edges.page.left, top: room.y, width: room.width, height: room.height } : undefined
  const mode = docked ? columns && place.opened ? 'hidden' : 'docked' : place.whole && over !== null ? 'takeover' : 'hidden'
  return (
    <Frame layout={layout} edges={edges} mode={mode} over={over} words={words}
      nav={SYSTEM_BAR && !ours ? null : navOf({ loaded: { words }, frame, place }, onLeave)}
      page={
        <NavigationContainer ref={place.nav} linking={linking} theme={colors} onReady={() => { place.onReady(); onReady?.() }} onStateChange={place.moved}>
          <ColumnsHere.Provider value={here}><AppTabs words={words} docked={docked} ours={ours} pages={pages} pageLayout={pageLayout} columns={columns !== null} small={columns !== null || sideColumn(insets)} size={size} onRoom={onRoom} onFree={onFree} onPress={onLeave} /></ColumnsHere.Provider>
        </NavigationContainer>
      }
      // In the room the bars leave, and in the second column, the system's own header has the title, over the pane.
      pane={<PaneTab.Provider value={place.tab}>
        <Pane title={!columns && (docked || !SYSTEM_BAR) ? words.orchestrator : null} top={(docked && !columns) || !over ? 0 : over.top} headTop={insets.top} headHeight={headHeight}
          foot={columns ? true : docked ? layout.nav === 'tabs' && Platform.OS !== 'ios' : !!over || layout.nav === 'tabs'} left={columns ? 0 : docked || !over ? edges.pane.left : 0} right={columns ? 0 : docked || !over ? edges.pane.right : 0} space={space}>
          {/* Below the header, wherever it is: nothing in it is to leave the header's height again. */}
          <Clear of>{children}</Clear>
        </Pane>
      </PaneTab.Provider>}
      after={after?.(room)} />
  )
}

const same = (a: LayoutRectangle, b: LayoutRectangle): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
