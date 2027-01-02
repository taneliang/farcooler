/// A tab's two columns in the system's own split view (ov-2285): UISplitViewController, by react-native-screens' Split.Host.
/// The edges, the divider, dragging and hiding are the system's, and which page is there is the model's (place.ts).
///
/// With one column everything is in the list's, as on a phone: the system's Back and its swipe are that stack's own, and
/// the other column is empty and out of sight. The split view's own swipe, which brings a hidden list, is off then, so that a swipe
/// from the edge is Back's alone. So folding makes nothing of the list again. How many columns there are is
/// `appLayoutOf`'s to say, and SplitColumn.swift has UIKit follow it.

import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { Split, type SplitColumnMetrics, type SplitHostCommands } from 'react-native-screens/experimental'

import { SplitColumn, SplitSeat } from '../../modules/fc-device/split-column'
import { windowLog } from '../screens/list-log'

/// The least and the most that a list is dragged to. What is opened keeps a phone's narrowest page.
const LEAST = 260, MOST = 480, REST = 280
/// What a list opens at: docs/mac-app.md's. An iPhone Duo upright has less room, and says so.
export const WIDE = 320
/// How wide the system makes the columns, for a list of `width`: that exactly where a fold `parts` them.
export const metricsOf = (width: number, parts: boolean): SplitColumnMetrics => parts ? { minimumPrimaryColumnWidth: width, preferredPrimaryColumnWidthOrFraction: width, maximumPrimaryColumnWidth: width, minimumSecondaryColumnWidth: REST }
  : { minimumPrimaryColumnWidth: LEAST, preferredPrimaryColumnWidthOrFraction: Math.min(WIDE, width), maximumPrimaryColumnWidth: MOST, minimumSecondaryColumnWidth: REST }

export interface Shown { show(): void }

export function SplitColumns({ two, width, fold, foot, alone, list, open, onHidden, shown }: {
  two: boolean
  /// The list's, where the model gives it one.
  width: number
  /// What a display that is partly folded keeps free between the columns, and then the list ends where that starts. Else 0.
  fold: number
  /// What the strip takes of the foot of the column it is in: the list's, and what is opened's while that is `alone`.
  foot: number
  alone: boolean
  list: ReactNode
  open: ReactNode
  /// The person has hidden the list, by a swipe or its key, or brought it back. Only the system says so, and a window that
  /// narrows and widens again has it as it was.
  onHidden(hidden: boolean): void
  /// Given the way to bring it back.
  shown: { current: Shown | null }
}): ReactNode {
  const host = useRef<SplitHostCommands>(null)
  useEffect(() => { shown.current = { show: () => host.current?.show('primary') }; return () => { shown.current = null } }, [shown])
  const metrics = useMemo(() => metricsOf(width, fold > 0), [fold, width])
  const changed = useCallback(({ nativeEvent: { nextDisplayMode } }: { nativeEvent: { nextDisplayMode: string } }) => onHidden(nextDisplayMode === 'secondaryOnly'), [onHidden])
  return (
    <View style={styles.fill} collapsable={false}>
      <Split.Host ref={host} columnMetrics={metrics} preferredDisplayMode="oneBesideSecondary" preferredSplitBehavior="tile" presentsWithGesture={two} topColumnForCollapsing="primary" onDisplayModeWillChange={changed}
        {...windowLog && { onCollapse: () => windowLog?.('the system made its columns one'), onExpand: () => windowLog?.('the system made its column two') }}>
        <Split.Column><View style={styles.fill} collapsable={false}>{list}{SplitColumn && <SplitColumn two={two} foot={alone ? 0 : foot} fold={0} style={styles.none} />}</View></Split.Column>
        <Split.Column><View style={styles.fill} collapsable={false}>{two && open}{SplitColumn && <SplitColumn two={two} foot={alone ? foot : 0} fold={fold} style={styles.none} />}</View></Split.Column>
      </Split.Host>
      {SplitSeat && <SplitSeat style={styles.none} />}
    </View>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1, minWidth: 0, minHeight: 0 }, none: { position: 'absolute', width: 1, height: 1 } })
