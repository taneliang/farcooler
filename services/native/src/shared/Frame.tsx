/// The app's frame (ov-2025), one for the web, Android and iOS: the
/// navigation, the page, and the orchestrator beside it. Which goes where at
/// which size is glacier-core's select/layout.ts (ov-1910's five bands, the
/// height rule, the pane's widths, the row heights); this puts them there.
///
/// - The navigation is at the side, or at the foot on a phone.
/// - From 744 px the orchestrator is docked beside the page on every screen.
///   Under it, it has the whole panel while it is asked for. The app docks it
///   on iPhone Duo's inner display upright too (ov-2098). With two columns in
///   the page (ov-2216) it is laid over the second, `over`, while nothing is open there.
/// - Turning the window changes only the boxes' styles. The page and the
///   conversation keep their places in the tree, so neither is made again:
///   what is typed, opened and scrolled to stays. The conversation is made
///   the first time it shows, and is then kept while a phone shows the page.
///
/// On iOS and Android the page holds the system's own bars, and undocked the
/// orchestrator is laid in the room they leave (`over`, ov-2091).
///
/// What is in each box is the platform's: the web hands in its sidebar, tab
/// bar and pane, drawn by shell.css and pane.css; the app its own
/// (screens/AppNav.tsx, screens/NativeOrchestrator.tsx).

import { createContext, useContext, useRef, useSyncExternalStore, type ComponentRef, type ReactNode, type Ref } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import { layoutOf, type Edges, type Layout } from '@farcooler/glacier-core/select/layout'
import type { PaneMode } from '@farcooler/glacier-core/store/store'
import { look, type Web } from './look'
import { useTheme } from './theme'
import { WEB } from './web'

const onResize = (changed: () => void): (() => void) => {
  window.addEventListener('resize', changed)
  return () => window.removeEventListener('resize', changed)
}
// The window, not react-native-web's Dimensions: those shrink as a phone's keyboard opens, which would move the tabs.
const windowLayout = (): Layout => layoutOf(window.innerWidth, window.innerHeight)
const useWebLayout = (): Layout => useSyncExternalStore(onResize, windowLayout)
/// The app's layout, by its window and the system's edges (screens/room.ts); null where nothing gives one.
export const AppLayout = createContext<Layout | null>(null)
const useNativeLayout = (): Layout => {
  const { width, height } = useWindowDimensions()
  return useContext(AppLayout) ?? layoutOf(width, height)
}

/// The window's layout. It changes only at an edge between two, not with each pixel.
export const useLayout: () => Layout = WEB ? useWebLayout : useNativeLayout

/// Whether what this is drawn in shows: the pane is kept while a phone shows the page, and iOS and Android don't tell a
/// list in it that it is hidden, by its size or otherwise (screens/kept-list.tsx, ov-2168).
export const PaneShows = createContext(true)

/// The tab the app is on, told to the pane: docked beside the page, nothing else of it changes with a tab (ov-2234).
export const PaneTab = createContext<string | null>(null)

export interface Room { left: number; top: number; width: number; height: number }

export interface FrameProps {
  layout: Layout
  /// What the app's boxes leave to the system at their sides; the web's stylesheets do that themselves.
  edges?: Edges
  /// How the orchestrator shows; `hidden` while a phone shows the page.
  mode: PaneMode | 'hidden'
  /// The sidebar, the rail or the tab bar, as `layout.nav` says; null before there is anywhere to go.
  nav: ReactNode
  page: ReactNode
  /// The orchestrator; null when there is none to draw.
  pane: ReactNode
  /// Where the system's own bars are in the page (the app's, ov-2091), the room they leave: the orchestrator is laid over
  /// the page there, and the page stays, with its bars. Its box starts at the page's top, so what is in it leaves `top`
  /// itself, and a touch above it is the header's.
  over?: Room | null
  /// What stands at the edge for a folded pane.
  rail?: ReactNode
  /// The page's and the pane's names, for a screen reader.
  words: { page: string; pane: string }
  /// Drawn before the panel (a phone's top bar) and after everything (dialogs).
  before?: ReactNode
  after?: ReactNode
  /// The web's own: the outer element, and its `data-` attributes.
  frameRef?: Ref<ComponentRef<typeof View>>
  data?: Web['data']
}

export function Frame(props: FrameProps): ReactNode {
  const { layout, edges, mode, words, over } = props
  const t = useTheme()
  const made = useRef(false)
  if (mode !== 'hidden' && mode !== 'collapsed') made.current = true
  const foot = layout.nav === 'tabs'
  const whole = mode === 'takeover'
  const docked = mode === 'docked'
  const first = docked && edges?.paneFirst
  // Laid over a part of the page: on its own tab, or in the second of the app's two columns.
  const laid = !!over && (whole || (docked && layout.list !== undefined))
  const line = first ? { borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.border } : { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: t.border }
  const box = (style: object, web: Web): object => WEB ? { ...look(undefined, web), style: [{ $$css: true, c: web.c }, style] } : { style, testID: web.c?.split(' ')[0] }
  return (
    <View ref={props.frameRef} {...box({ ...(foot ? boxes.column : boxes.row), ...(WEB ? {} : { flex: 1, backgroundColor: t.bgPanel }) }, { c: 'g-shell g-rn', data: props.data })}>
      {props.before}
      {foot ? null : props.nav}
      <View {...box({ ...boxes.row, ...boxes.fill, ...(first && { flexDirection: 'row-reverse' }) }, { c: 'g-panel' })}>
        <View {...box(whole && !over ? boxes.gone : { ...boxes.column, ...boxes.fill, ...(edges && { paddingLeft: edges.page.left, paddingRight: edges.page.right, paddingBottom: edges.page.bottom }) },
          { c: 'g-page', role: 'main', nativeID: 'g-page', 'aria-label': words.page, data: { region: 'page' } })}>
          {props.page}
        </View>
        {(mode === 'collapsed' || mode === 'overlay') && (
          <View {...box(boxes.column, { c: 'g-pane', role: 'complementary', 'aria-label': words.pane, data: { mode: 'collapsed', region: mode === 'collapsed' ? 'pane' : undefined } })}>
            {props.rail}
          </View>
        )}
        {props.pane && made.current && mode !== 'collapsed' && (
          <View {...box(mode === 'hidden' ? boxes.gone : laid ? { ...boxes.column, position: 'absolute', top: 0, left: over.left, width: over.width, height: over.top + over.height } : whole ? { ...boxes.column, ...boxes.fill }
            : { ...boxes.column, ...(docked ? { width: (layout.dock ?? 0) + (edges?.pane.grow ?? 0), flexShrink: 0 } : {}), ...(WEB ? {} : line) },
          { c: 'g-pane', role: 'complementary', 'aria-label': words.pane, data: { mode, region: 'pane', sheet: mode === 'overlay' ? 'true' : undefined } })}
          // Always a view of its own: React Native leaves one out of the system's tree when it can, which `display: none`
          // stops, so hiding the pane took its list out of the window and put it back in another view (ov-2168).
          collapsable={WEB ? undefined : false}
          accessibilityLabel={WEB ? undefined : words.pane} pointerEvents={laid ? 'box-none' : undefined}>
            <PaneShows.Provider value={mode !== 'hidden'}>{props.pane}</PaneShows.Provider>
          </View>
        )}
      </View>
      {foot ? props.nav : null}
      {props.after}
    </View>
  )
}

const boxes = {
  row: { display: 'flex', flexDirection: 'row' },
  column: { display: 'flex', flexDirection: 'column' },
  fill: { flex: 1, minWidth: 0, minHeight: 0 },
  gone: { display: 'none' },
} as const
