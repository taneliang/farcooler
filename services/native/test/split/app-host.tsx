/// A stand-in for react-native-screens' Split.Host (4.31.0) and SplitColumn.swift in Chrome, for the app's own columns
/// (ov-2285). It keeps what the app counts on, and says nothing of what UIKit does: that is the CI Mac's to show.
///
/// - Two columns are made once and stay made, on show or not.
/// - SplitColumn says how many show in its own split view, each tab's its own (ov-2357), and not the window's width. With one, it is `topColumnForCollapsing`.
/// - In a tab the library's split view has no columns until SplitSeat, beside it, gives it them. So it is out of sight without one.
/// - `foot` is room at a column's foot, as UIKit's safe area is: a list scrolls under it and ends above it, and what is
///   opened ends above it. The strip is over that room, by its own style, as in the app. A tap on a row under it scrolls the
///   list and never the page, which a browser would do too.
///   Half folded across, both are in the first column: the list is at its foot, and what is opened, over it, gives nothing.
/// - The person can hide the list (`system-hide`), and bring it back the same way, as with the system's key; `show` brings
///   it back too. The host says so each time.

import { Children, createContext, useContext, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from 'react'
import { Pressable, StyleSheet, View, type ViewProps } from 'react-native'

export const SPLIT = true
export const SafeAreaView = ({ edges: _, style, ...props }: ViewProps & { edges?: object }): ReactNode => <View {...props} style={[{ flex: 1 }, style]} />

/// How many columns each host was told that it has, by either of its own.
function told() {
  let wide = false
  const heard = new Set<() => void>()
  return { read: () => wide, subscribe: (listener: () => void): (() => void) => { heard.add(listener); return () => { heard.delete(listener) } }, tell(two: boolean): void { wide = two; heard.forEach(listener => listener()) } }
}
const Told = createContext<ReturnType<typeof told> | null>(null)
document.head.appendChild(document.createElement('style')).textContent = `
[data-testid="system-split"]:not(:has(~ [data-testid="split-seat"])) { display: none !important }
html, body, #root, [data-testid="shell"], [data-testid="system-split"] { overflow: clip !important }
[data-testid="column-list"] [data-testid$="-list"] { padding-bottom: var(--foot); scroll-padding-bottom: var(--foot) }
[data-testid="column-open"] > :not(:has([data-testid="list-strip"])) { margin-bottom: var(--foot) }
[data-testid="column-list"] ~ [data-testid="column-open"] > :not(:has([data-testid="list-strip"])) { margin-bottom: 0 }`
export function SplitColumn({ two, foot }: { two: boolean; foot: number }): ReactNode {
  const here = useRef<View>(null)
  const host = useContext(Told)!
  useEffect(() => host.tell(two), [host, two])
  useLayoutEffect(() => (here.current as unknown as HTMLElement).parentElement!.style.setProperty('--foot', `${foot}px`), [foot])
  return <View ref={here} style={styles.gone} />
}

export const SplitSeat = (): ReactNode => <View testID="split-seat" style={styles.gone} />

const Part = ({ children }: { children?: ReactNode }): ReactNode => children
function Host({ ref, children, columnMetrics: metrics, topColumnForCollapsing: top, onDisplayModeWillChange }: {
  ref?: Ref<object>; children: ReactNode; columnMetrics: Record<string, number>; topColumnForCollapsing: string
  onDisplayModeWillChange(event: { nativeEvent: { nextDisplayMode: string } }): void
}): ReactNode {
  const [own] = useState(told), two = useSyncExternalStore(own.subscribe, own.read)
  const [hidden, setHidden] = useState(false)
  const turn = (to: boolean): void => { setHidden(to); onDisplayModeWillChange({ nativeEvent: { nextDisplayMode: to ? 'secondaryOnly' : 'oneBesideSecondary' } }) }
  useImperativeHandle(ref, () => ({ show: () => turn(false), hide: () => turn(true) }))
  const [list, open] = Children.toArray(children)
  if (top !== 'primary') throw new Error(`with one column, the split view shows ${top}`)
  return (
    <Told.Provider value={own}><View style={styles.row} testID="system-split">
      <View style={two && hidden ? styles.gone : two ? { width: metrics.preferredPrimaryColumnWidthOrFraction } : styles.fill}>{list}</View>
      <View style={two ? styles.fill : styles.gone}>{open}</View>
      {two && <Pressable testID="system-hide" aria-label="Hide" onPress={() => turn(!hidden)} style={styles.hide} />}
    </View></Told.Provider>
  )
}
export const Split = { Host, Column: Part, Inspector: Part }

const styles = StyleSheet.create({ row: { flex: 1, minHeight: 0, flexDirection: 'row' }, fill: { flex: 1, minWidth: 0, minHeight: 0 }, gone: { display: 'none' }, hide: { position: 'absolute', left: 0, top: 0, width: 4, height: 4 } })
