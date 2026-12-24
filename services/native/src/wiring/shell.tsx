/// The app's one frame with the system's own bars in it (ov-2091, from
/// ov-2088's TabFrame): the tabs in the page (tabs.tsx), and the orchestrator
/// docked beside them, or laid in the room the bars leave on its own tab.
/// Either way it is the one pane, in one place in the tree, so neither a tab nor
/// a turn makes it again: its words, the line being read and what is typed
/// stay, with nothing to restore.

import { NavigationContainer, type LinkingOptions, type Theme as Colors } from '@react-navigation/native'
import { useCallback, useState, type ReactNode } from 'react'
import { Platform, type LayoutRectangle } from 'react-native'

import { Clear } from '../screens/header'
import { Frame } from '../shared/Frame'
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
  const { layout, dock, edges, headHeight } = frame
  const [room, setRoom] = useState<LayoutRectangle | null>(null)
  const onRoom = useCallback((now: LayoutRectangle) => setRoom(was => was && was.x === now.x && was.y === now.y && was.width === now.width && was.height === now.height ? was : now), [])
  const docked = dock !== null
  // Android's own bar can't lose the orchestrator's tab while that is docked, on an open foldable with its tabs at the foot either.
  const ours = SYSTEM_BAR && Platform.OS !== 'ios' && (docked || layout.nav !== 'tabs')
  const over = SYSTEM_BAR ? room && { left: room.x + edges.page.left, top: room.y, width: room.width, height: room.height } : undefined
  const mode = docked ? 'docked' : place.whole && over !== null ? 'takeover' : 'hidden'
  return (
    <Frame layout={layout} edges={edges} mode={mode} over={over} words={words}
      nav={SYSTEM_BAR && !ours ? null : navOf({ loaded: { words }, frame, place }, onLeave)}
      page={
        <NavigationContainer ref={place.nav} linking={linking} theme={colors} onReady={() => { place.onReady(); onReady?.() }} onStateChange={place.moved}>
          <AppTabs words={words} docked={docked} ours={ours} pages={pages} pageLayout={pageLayout} onRoom={onRoom} onPress={onLeave} />
        </NavigationContainer>
      }
      pane={
        // In the room the bars leave, the system's own header has the title, over this.
        <Pane title={docked || !SYSTEM_BAR ? words.orchestrator : null} top={docked || !over ? 0 : over.top} headHeight={headHeight}
          foot={docked ? layout.nav === 'tabs' && Platform.OS !== 'ios' : !!over || layout.nav === 'tabs'} left={docked || !over ? edges.pane.left : 0} right={docked || !over ? edges.pane.right : 0} space={space}>
          {/* Below the header, wherever it is: nothing in it is to leave the header's height again. */}
          <Clear of>{children}</Clear>
        </Pane>
      }
      after={after?.(room)} />
  )
}
