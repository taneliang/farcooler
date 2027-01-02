/// A stand-in for react-native-screens' Split.Host (4.31.0) and SplitColumn.swift in Chrome, for the app's own columns
/// (ov-2285). It keeps what the app counts on, and says nothing of what UIKit does: that is the CI Mac's to show.
///
/// - Two columns are made once and stay made, on show or not.
/// - SplitColumn says how many show, and not the window's width. With one, it is `topColumnForCollapsing`.
/// - In a tab the library's split view has no columns until SplitSeat, beside it, gives it them. So it is out of sight without one.
/// - `foot` is room at a column's foot, as UIKit's safe area is: a list scrolls under it and ends above it, and what is
///   opened ends above it. The strip is over that room, by its own style, as in the app. A tap on a row under it scrolls the
///   list and never the page, which a browser would do too.
///   Half folded across, both are in the first column: the list is at its foot, and what is opened, over it, gives nothing.
/// - The person can hide the list (`system-hide`), and bring it back the same way, as with the system's key; `show` and
///   `preferredDisplayMode` do too. The host says so each time.
/// - With one column, `show` says which. Where SplitColumn lets the swipe back be (Workspaces under the chat, ov-2370), `system-swipe` is
///   one: it says that it has begun, moves, and then the first column says that it is there.

import { Children, createContext, useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Pressable, StyleSheet, View, type ViewProps } from 'react-native'

import type { Part } from '../../src/wiring/front'

export const SPLIT = true, SPLIT_FRONT = true, splitsFront = true
/// A column's own room, in place of src/wiring/column-room.tsx: its width as it is laid out, clear of what the window makes of it.
export function ColumnRoom({ first, children }: { first: Part; children(part: Part): ReactNode }): ReactNode {
  const [width, setWidth] = useState(0)
  return <View style={styles.fill} onLayout={({ nativeEvent: { layout } }) => { if (layout.width) setWidth(layout.width) }}>{children(width ? { ...first, width } : first)}</View>
}
export const SafeAreaView = ({ edges: _, style, ...props }: ViewProps & { edges?: object }): ReactNode => <View {...props} style={[{ flex: 1 }, style]} />

/// What the SplitColumn in a host's columns has last told it.
interface Told { two: boolean; back: boolean; onSwipe?(): void }
const Tells = createContext<(told: Told) => void>(() => {})
document.head.appendChild(document.createElement('style')).textContent = `
[data-testid="system-split"]:not(:has(~ [data-testid="split-seat"])) { display: none !important }
html, body, #root, [data-testid="shell"], [data-testid="system-split"] { overflow: clip !important }
[data-testid="column-list"] [data-testid$="-list"] { padding-bottom: var(--foot); scroll-padding-bottom: var(--foot) }
[data-testid="column-open"] > :not(:has([data-testid="list-strip"])) { margin-bottom: var(--foot) }
[data-testid="column-list"] ~ [data-testid="column-open"] > :not(:has([data-testid="list-strip"])) { margin-bottom: 0 }`
export function SplitColumn({ two, foot, back = false, onSwipe }: { two: boolean; foot: number; back?: boolean; onSwipe?(): void }): ReactNode {
  const here = useRef<View>(null), tell = useContext(Tells)
  useLayoutEffect(() => tell({ two, back, onSwipe }), [tell, two, back]) // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => (here.current as unknown as HTMLElement).parentElement!.style.setProperty('--foot', `${foot}px`), [foot])
  return <View ref={here} style={styles.gone} />
}

export const SplitSeat = (): ReactNode => <View testID="split-seat" style={styles.gone} />

const Column = ({ children }: { children?: ReactNode; onDidAppear?(): void }): ReactNode => children
function Host({ ref, children, columnMetrics: metrics, topColumnForCollapsing: top, preferredDisplayMode: mode, presentsWithGesture, onDisplayModeWillChange }: {
  ref?: Ref<object>; children: ReactNode; columnMetrics: Record<string, number>; topColumnForCollapsing: string; preferredDisplayMode: string; presentsWithGesture: boolean
  onDisplayModeWillChange(event: { nativeEvent: { nextDisplayMode: string } }): void
}): ReactNode {
  const [told, tell] = useState<Told>({ two: false, back: false }), { two } = told
  const [hidden, setHidden] = useState(mode === 'secondaryOnly'), [one, setOne] = useState(top)
  const turn = (to: boolean): void => { if (to === hidden) return; setHidden(to); onDisplayModeWillChange({ nativeEvent: { nextDisplayMode: to ? 'secondaryOnly' : 'oneBesideSecondary' } }) }
  useImperativeHandle(ref, () => ({ show: (column: string) => two ? turn(false) : setOne(column), hide: () => turn(true) }))
  const was = useRef({ mode, two })
  useLayoutEffect(() => {
    const before = was.current
    was.current = { mode, two }
    if (before.mode !== mode) turn(mode === 'secondaryOnly')
    if (before.two && !two) setOne(top)
  })
  const [list, open] = Children.toArray(children) as { props: { onDidAppear?(): void } }[]
  const swipe = (): void => { told.onSwipe?.(); setOne('primary'); list.props.onDidAppear?.() }
  return (
    <Tells.Provider value={tell}><View style={styles.row} testID="system-split">
      <View style={(two ? hidden : one !== 'primary') ? styles.gone : two ? { width: metrics.preferredPrimaryColumnWidthOrFraction } : styles.fill}>{list as ReactNode}</View>
      <View style={two || one === 'secondary' ? styles.fill : styles.gone}>{open as ReactNode}</View>
      {two && presentsWithGesture && <Pressable testID="system-hide" aria-label="Hide" onPress={() => turn(!hidden)} style={styles.hide} />}
      {!two && told.back && one === 'secondary' && <Pressable testID="system-swipe" aria-label="Swipe" onPress={swipe} style={styles.hide} />}
    </View></Tells.Provider>
  )
}
export const Split = { Host, Column, Inspector: Column }

const styles = StyleSheet.create({ row: { flex: 1, minHeight: 0, flexDirection: 'row' }, fill: { flex: 1, minWidth: 0, minHeight: 0 }, gone: { display: 'none' }, hide: { position: 'absolute', left: 0, top: 0, width: 4, height: 4 } })
