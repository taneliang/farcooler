/// The app's window (ov-2243, docs/app-navigation.md): a workspace's work, in the tabs with the system's own bars
/// (tabs.tsx), and over all of it the chat with its orchestrator (chat.tsx), which is up, down, or on its way with a finger
/// (slide.tsx). Both are made once and kept: neither a tab, a turn nor the way between them makes one again.
///
/// Where the window has two columns each tab has its list and what was opened from it side by side (columns.tsx). Where it
/// has room for the chat too, that has a column of its own after them (ov-2273): the same layer, no longer over the work but
/// at its side, and the work ends where it starts.

import { NavigationContainer, type Theme as Colors } from '@react-navigation/native'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Platform, StyleSheet, View, type LayoutRectangle, type StyleProp, type ViewStyle } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { MacHand } from '../../modules/fc-device/mac-hand'
import { columnsOf, NAV_WIDTH } from '@farcooler/glacier-core/select/layout'
import { askable } from '@farcooler/glacier-core/select/navigation'
import { Doors, RowHand } from '../mac/hands'
import { keysHere } from '../screens/keys-here'
import { useStill } from '../screens/motion'
import { SPLIT } from '../screens/split'
import { Hands } from '../shared/hand'
import { PaneShows } from '../shared/shows'
import { useTheme } from '../shared/theme'
import { useNamed } from '../screens/Spaces'
import { showBeside } from './beside'
import { Chat } from './chat'
import { ColumnsHere, Foot } from './columns'
import { CHAT_BOX } from './key-actions'
import { Nav } from './nav'
import { SETTLE } from './settled'
import { Lift, useSlide } from './slide'
import { Still, StillWork, useStillWords, useStillWork } from './still-words'
import type { Wired } from './stack'
import { ACCESSORY, DrawnStrip, ListStrip } from './strip'
import { SYSTEM_BAR } from './tab-navigator'
import { AppTabs, type TabPages } from './tabs'

export type PageLayout = Parameters<typeof AppTabs>[0]['pageLayout']

export function Shell({ app, colors, pages, pageLayout, whose, children, onReady, after }: {
  app: Wired
  colors: Colors
  pages: TabPages
  pageLayout?: PageLayout
  /// The workspace's name, for the chat's head.
  whose: ReactNode
  /// The conversation.
  children: ReactNode
  onReady?(): void
  /// Drawn after everything.
  after?: ReactNode
}): ReactNode {
  const { frame, place, workspace, loaded } = app, { words } = loaded
  const { layout, edges, height, fold, beside, fits, onNav } = frame
  /// The work's own width and edges: the chat's column, where it has one, has the window's right side.
  const width = frame.width - (beside ?? 0)
  const insets = useMemo(() => beside === null ? frame.insets : { ...frame.insets, right: 0 }, [frame.insets, beside === null])
  const t = useTheme()
  const windowName = place.chat ? words.orchestrator : words.screens[place.place]
  useEffect(() => { FcDevice.nameWindow?.(windowName) }, [windowName])
  const named = useNamed(app.connection.source)
  /// What the bars leave of a tab for two columns, as it last said and the time before, and the window it said it of: until
  /// a turned one has, it is reckoned. iOS lays out what measures before it has given it any insets, which each tab coming
  /// on show says again (bars.tsx, ov-2256): what reaches past the window's own is never used.
  const [free, setFree] = useState<{ of: string; said: LayoutRectangle; before: LayoutRectangle | null } | null>(null)
  const size = `${width} ${height}`
  const clear = useCallback((room: LayoutRectangle) => Platform.OS !== 'ios' || within(room, width, height, insets), [width, height, insets])
  const onFree = useCallback((now: LayoutRectangle) => setFree(was => {
    if (was?.of !== size) return { of: size, said: now, before: null }
    // Kept even where it isn't clear: the window's own insets may be heard after it (a half turn moves them).
    return same(was.said, now) ? was : { of: size, said: now, before: clear(was.said) ? was.said : was.before }
  }), [size, clear])
  const room = free?.of !== size ? undefined : clear(free.said) ? free.said : free.before && clear(free.before) ? free.before : undefined
  /// What the system's own bar or sidebar takes at the side, once it is at rest: the chat's column is there by what is left.
  const taken = Platform.OS === 'ios' && room ? Math.round(room.x - insets.left) : null
  useEffect(() => {
    if (taken === null) return
    const rests = setTimeout(() => onNav(taken), SETTLE)
    return () => clearTimeout(rests)
  }, [taken, onNav])
  // Our own navigation is beside the tabs, or under them, and the box round them has left the system's edges: iOS's are in the tab.
  const side = Platform.OS === 'ios' || layout.nav === 'tabs' ? 0 : NAV_WIDTH[layout.nav] + insets.left
  const inside = useMemo((): LayoutRectangle => room ? room
    : Platform.OS === 'ios' ? { x: insets.left, y: insets.top, width: width - insets.left - insets.right, height: height - insets.top - insets.bottom }
      : { x: 0, y: 0, width: width - side - edges.left - edges.right, height }, [room, insets, width, height, side, edges])
  const start = side + edges.left
  const columns = useMemo(() => layout.list === undefined ? null : columnsOf(layout.list, { left: start + inside.x, width: inside.width, height: inside.y + inside.height }, fold), [layout, start, inside, fold])
  const here = useMemo(() => columns && { columns, left: inside.x }, [columns, inside])
  // Android has no system part for a bar at the side, and the web export none at all (nav.tsx).
  const ours = !SYSTEM_BAR || (Platform.OS !== 'ios' && layout.nav !== 'tabs')
  // Only iOS's tabs reach the window's foot, under its bar. The others end over the bar.
  const under = Platform.OS === 'ios' ? Math.max(0, height - inside.y - inside.height) : 0
  // The system's accessory is as wide as the tabs, so over both columns. The strip is the list's (ov-2285): over its foot in
  // the system's split view, which is told to end the rows clear of it, and under it in columns of ours.
  // Beside the chat there is none: what it says and opens is on show.
  const foots = beside !== null ? null : SPLIT && columns ? <ListStrip {...app} bottom={under} /> : ACCESSORY && !columns ? null : <DrawnStrip {...app} />
  const nav = ours && <Nav nav={layout.nav} words={words} workspace={workspace} place={place.place} onGo={place.tab} />
  const foot = layout.nav === 'tabs'

  // Partly folded, nothing is on the fold: the chat is after one that parts the columns, and over one that runs across.
  const chatIn = useMemo(() => beside !== null ? { ...frame.insets, left: 0 } : !fold?.active || !columns ? insets
    : columns.stack ? { ...insets, bottom: height - columns.stack.top } : columns.gap ? { ...insets, left: fold.x + fold.width } : insets, [fold, columns, insets, height, beside === null, frame.insets])
  const { chat, over, work, toChat, down, ask, used } = place
  const shows = chat || beside !== null
  const askBeside = useCallback(() => { ask(); keysHere.boxes.get(CHAT_BOX)?.focus() }, [ask])
  /// Which of the two a finger or the pointer was last on. It takes no touch.
  const [onChat, onWork] = useMemo(() => [true, false].map(chat => beside === null ? undefined : () => { used(chat); return false }), [used, beside === null])
  const held = useStillWords(workspace, shows), working = useStillWork()
  const slide = useSlide({ shows, over, beside: beside !== null, height, still: useStill(), words: held, work: working, turn: useCallback((up: boolean) => up ? toChat() : down(), [toChat, down]) })
  return (
    <Window back={place.backByKey} style={[styles.fill, { backgroundColor: t.bgPanel }]}>
      <Hands.Provider value={MacHand ? RowHand : null}><Doors.Provider value={place.link}>
      <StillWork work={working}><Lift.Provider value={slide.lift}>
        <View testID="work" collapsable={false} onStartShouldSetResponderCapture={onWork} style={[styles.fill, !foot && styles.row, { marginRight: beside ?? 0 }]} accessibilityElementsHidden={chat} importantForAccessibility={chat ? 'no-hide-descendants' : 'auto'} aria-hidden={chat}>
          {!foot && nav}
          <View accessibilityLabel={words.page} style={[styles.fill, { paddingLeft: edges.left, paddingRight: edges.right, paddingBottom: edges.bottom }]}>
            <NavigationContainer ref={place.container} theme={colors} onReady={() => { place.onReady(); onReady?.() }} onStateChange={place.moved}>
              <PaneShows.Provider value={!chat}><Foot.Provider value={foots}><ColumnsHere.Provider value={here}>
                <AppTabs app={app} ours={ours} pages={pages} pageLayout={pageLayout} columns={columns !== null} size={size} onFree={onFree} />
              </ColumnsHere.Provider></Foot.Provider></PaneShows.Provider>
            </NavigationContainer>
          </View>
          {foot && nav}
        </View>
      </Lift.Provider></StillWork>
      <Chat width={beside ?? width} height={height} insets={chatIn} slide={slide} shows={shows} over={over} beside={beside !== null} onTouch={onChat}
        onBeside={fits ? () => showBeside(app, beside === null) : undefined} onAsk={beside !== null && askable(place.nav) !== null ? askBeside : undefined} title={words.orchestrator} name={words.pane} whose={whose} named={named} words={words} workspace={workspace} place={place.place} onWork={work} onAway={down}><Still words={held} workspace={workspace}>{children}</Still></Chat>
      {after}
      </Doors.Provider></Hands.Provider>
    </Window>
  )
}

/// The window's own box. On a Mac it takes a two-finger swipe back.
function Window({ back, style, children }: { back(): void; style: StyleProp<ViewStyle>; children: ReactNode }): ReactNode {
  return MacHand
    ? <MacHand testID="shell" style={style} back onBack={back}>{children}</MacHand>
    : <View testID="shell" style={style}>{children}</View>
}

/// Whether a room keeps clear of the window's own insets. A point of rounding is let by.
const within = ({ x, y, width, height }: LayoutRectangle, wide: number, high: number, { top, right, bottom, left }: { top: number; right: number; bottom: number; left: number }): boolean =>
  x >= left - 1 && y >= top - 1 && x + width <= wide - right + 1 && y + height <= high - bottom + 1
const same = (a: LayoutRectangle, b: LayoutRectangle): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
const styles = StyleSheet.create({ fill: { flex: 1, minWidth: 0, minHeight: 0 }, row: { flexDirection: 'row' } })
