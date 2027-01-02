/// What a column of the system's split view has for itself (ov-2370): its width, and what it keeps clear of. Only UIKit knows either: a
/// column is dragged, has the system's bar over it, and the second may run under the first, which its safe area then says.

import { useCallback, useState, type ReactNode } from 'react'
import { SafeAreaListener } from 'react-native-safe-area-context'

import type { Part } from './front'

const SIDES = ['top', 'right', 'bottom', 'left'] as const
const none = (insets: Part['insets']): boolean => SIDES.every(side => !insets[side])

/// `first` is what the window makes of it, until the column has said.
export function ColumnRoom({ first, children }: { first: Part; children(part: Part): ReactNode }): ReactNode {
  const [said, setSaid] = useState<Part | null>(null), clear = none(first.insets)
  const hear = useCallback(({ insets, frame: { width } }: { insets: Part['insets']; frame: { width: number } }): void => {
    // A column that is out of sight is in no window, and keeps clear of nothing. It is as it was when it is back.
    if (none(insets) && !clear) return
    setSaid(was => was && was.width === width && SIDES.every(side => was.insets[side] === insets[side]) ? was : { insets, width })
  }, [clear])
  return <SafeAreaListener onChange={hear}>{children(said ?? first)}</SafeAreaListener>
}
