/// The web's frame (ov-2025): the navigation, the page, and the orchestrator
/// beside it. Which goes where at which size is glacier-core's
/// select/layout.ts (ov-1910's five bands, the height rule, the pane's widths,
/// the row heights); this puts them there. The app had it too, until its
/// orchestrator became a chat over its work (ov-2243, wiring/shell.tsx).
///
/// - The navigation is at the side, or at the foot on a phone.
/// - From 744 px the orchestrator is docked beside the page on every screen.
///   Under it, it has the whole panel while it is asked for.
/// - Turning the window changes only the boxes' styles. The page and the
///   conversation keep their places in the tree, so neither is made again:
///   what is typed, opened and scrolled to stays. The conversation is made
///   the first time it shows, and is then kept while a phone shows the page.
///
/// The web hands in what is in each box, its sidebar, tab bar and pane, drawn
/// by shell.css and pane.css.

import { useRef, useSyncExternalStore, type ComponentRef, type ReactNode, type Ref } from 'react'
import { View } from 'react-native'

import { layoutOf, type Layout } from '@farcooler/glacier-core/select/layout'
import type { PaneMode } from '@farcooler/glacier-core/store/store'
import { look, type Web } from './look'

const onResize = (changed: () => void): (() => void) => {
  window.addEventListener('resize', changed)
  return () => window.removeEventListener('resize', changed)
}
// The window, not react-native-web's Dimensions: those shrink as a phone's keyboard opens, which would move the tabs.
const windowLayout = (): Layout => layoutOf(window.innerWidth, window.innerHeight)
/// The window's layout. It changes only at an edge between two, not with each pixel.
export const useLayout = (): Layout => useSyncExternalStore(onResize, windowLayout)

export interface FrameProps {
  layout: Layout
  /// How the orchestrator shows; `hidden` while a phone shows the page.
  mode: PaneMode | 'hidden'
  /// The sidebar, the rail or the tab bar, as `layout.nav` says; null before there is anywhere to go.
  nav: ReactNode
  page: ReactNode
  /// The orchestrator; null when there is none to draw.
  pane: ReactNode
  /// What stands at the edge for a folded pane.
  rail?: ReactNode
  /// The page's and the pane's names, for a screen reader.
  words: { page: string; pane: string }
  /// Drawn before the panel (a phone's top bar) and after everything (dialogs).
  before?: ReactNode
  after?: ReactNode
  /// The outer element, and its `data-` attributes.
  frameRef?: Ref<ComponentRef<typeof View>>
  data?: Web['data']
}

export function Frame(props: FrameProps): ReactNode {
  const { layout, mode, words } = props
  const made = useRef(false)
  if (mode !== 'hidden' && mode !== 'collapsed') made.current = true
  const foot = layout.nav === 'tabs'
  const whole = mode === 'takeover'
  const box = (style: object, web: Web): object => ({ ...look(undefined, web), style: [{ $$css: true, c: web.c }, style] })
  return (
    <View ref={props.frameRef} {...box(foot ? boxes.column : boxes.row, { c: 'g-shell g-rn', data: props.data })}>
      {props.before}
      {foot ? null : props.nav}
      <View {...box({ ...boxes.row, ...boxes.fill }, { c: 'g-panel' })}>
        <View {...box(whole ? boxes.gone : { ...boxes.column, ...boxes.fill }, { c: 'g-page', role: 'main', nativeID: 'g-page', 'aria-label': words.page, data: { region: 'page' } })}>
          {props.page}
        </View>
        {(mode === 'collapsed' || mode === 'overlay') && (
          <View {...box(boxes.column, { c: 'g-pane', role: 'complementary', 'aria-label': words.pane, data: { mode: 'collapsed', region: mode === 'collapsed' ? 'pane' : undefined } })}>
            {props.rail}
          </View>
        )}
        {props.pane && made.current && mode !== 'collapsed' && (
          <View {...box(mode === 'hidden' ? boxes.gone : { ...boxes.column, ...(whole ? boxes.fill : mode === 'docked' && { width: layout.dock ?? 0, flexShrink: 0 }) },
            { c: 'g-pane', role: 'complementary', 'aria-label': words.pane, data: { mode, region: 'pane', sheet: mode === 'overlay' ? 'true' : undefined } })}>
            {props.pane}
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
