/// Workspaces and the chat as the two columns of the system's split view (ov-2370), on the Mac and iPhone Duo: where a tab's columns are
/// too (split.tsx). front.tsx says which of them shows and has the one layer they are in.
///
/// - With room for both, Workspaces is the first column. The system's sidebar button in its bar hides it, and so does a swipe on the
///   Duo and ⌃⌘S on the Mac (MacSidebar.swift). Hidden, the chat is full screen in the model's words, and the arrow in its head brings
///   Workspaces back, as do the same swipe and key. Over the lists the chat has none of these: only its own arrow leads to Workspaces.
/// - With one column both are in the system's own stack, and the chat comes in over Workspaces and goes back by its swipe.
/// - Both are made once. Only UIKit moves them, so a fold and the way between them keep the chat's words, its place and what is typed.
/// - Folded across, as a laptop is, one is over the other, which no split view does. Both are then in the chat's column, which stays, and our
///   full screen button is there.
///
/// Which of them shows is the model's (place.ts). What the person does with the system's own parts is told to it, and anything else
/// that UIKit does with the columns is put back.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View, type ViewProps } from 'react-native'
import { Screen, ScreenContainer } from 'react-native-screens'
import { Split, type SplitHostCommands } from 'react-native-screens/experimental'

import { columnsOf } from '@farcooler/glacier-core/select/layout'
import { SplitColumn, SplitSeat } from '../../modules/fc-device/split-column'
import { ColumnRoom } from './column-room'
import type { Part, Parts } from './front'
import { SETTLE } from './settled'
import { metricsOf, WIDE } from './split'
import type { Wired } from './stack'
import { hidesSpaces } from './ways'

export function SplitFront({ app: { frame, place }, front, parts, seen, list, chat }: {
  app: Wired
  front: 'both' | 'list' | 'chat'
  parts: Parts
  /// Some of the layer is in sight: it may be on its way down.
  seen: boolean
  /// What each column holds. `box` is set only where both are in one.
  list(part: Part, box?: ViewProps['style']): ReactNode
  chat(part: Part, box?: ViewProps['style']): ReactNode
}): ReactNode {
  const { nav, screen, full, toWorkspaces } = place, { width, height, insets, layout, fold } = frame
  const host = useRef<SplitHostCommands>(null)
  const columns = nav.columns === 1 || layout.list === undefined ? null : columnsOf(layout.list, { left: insets.left, width: width - insets.left - insets.right, height }, fold), across = !!columns?.stack
  /// How many columns UIKit has, and whether the first is hidden.
  const two = nav.columns === 2 && !across, hide = front === 'chat'
  /// Its own ways to hide it and bring it back.
  const can = two && hidesSpaces(screen)
  /// With one column, the one that shows. Out of sight the chat is made ready, as it is what comes up over the lists.
  const top = front === 'list' && seen ? 'primary' : 'secondary'

  // UIKit goes by `topColumnForCollapsing` as it makes two columns one, and after that by what it is told.
  const was = useRef({ two, top })
  useEffect(() => {
    const before = was.current
    was.current = { two, top }
    if (!two && !before.two && before.top !== top) host.current?.show(top)
  }, [two, top])

  /// The swipe back moves first, as a tab's stack does, and the model hears of it once Workspaces is there.
  const swiping = useRef(false)
  const listed = useCallback((): void => { if (swiping.current) { swiping.current = false; toWorkspaces() } }, [toWorkspaces])
  const talks = useCallback((): void => { swiping.current = false }, [])

  /// What UIKit last said of the first column, and what the app had then. It hides one too where a window has just become too narrow for two,
  /// before the app has heard of that. So what it says is the person's only if nothing else has changed for a while.
  const now = `${two} ${hide} ${width} ${height}`
  const at = useRef(now)
  at.current = now
  const [said, setSaid] = useState<{ hidden: boolean; now: string } | null>(null)
  const changed = useCallback(({ nativeEvent: { nextDisplayMode } }: { nativeEvent: { nextDisplayMode: string } }) => setSaid({ hidden: nextDisplayMode === 'secondaryOnly', now: at.current }), [])
  useEffect(() => {
    if (!two || !said || said.hidden === hide) return
    const rests = setTimeout(() => {
      if (!can || said.now !== now) host.current?.[hide ? 'hide' : 'show']('primary')
      else if (said.hidden) full()
      else toWorkspaces()
    }, SETTLE)
    return () => clearTimeout(rests)
  }, [said, two, hide, can, now, full, toWorkspaces])

  // Partly folded down its middle, the columns part at the fold, and a chat alone is after it.
  const wide = columns?.list ?? WIDE, gap = two && columns ? columns.gap : 0
  const metrics = useMemo(() => metricsOf(wide, gap > 0), [wide, gap])
  const clear = gap && hide ? wide + gap : gap
  const [turns, setTurns] = useState(0)
  const back = screen === 'chat'
  const own = { two, foot: 0, back, turns, onSwipe: () => { swiping.current = true }, style: styles.none }
  return (
    // A view controller of its own round the split view, which is told there how many columns it has (SplitColumn.swift). Without one that
    // would be the window's, and the tabs under this would be told too.
    <ScreenContainer style={styles.fill}>
      <Screen activityState={2} style={StyleSheet.absoluteFill}>
        <Split.Host ref={host} columnMetrics={metrics} preferredDisplayMode={hide ? 'secondaryOnly' : 'oneBesideSecondary'} preferredSplitBehavior="tile" displayModeButtonVisibility={can ? 'always' : 'never'}
          presentsWithGesture={can} topColumnForCollapsing={top} onDisplayModeWillChange={changed} onExpand={() => setTurns(n => n + 1)}>
          <Split.Column onDidAppear={listed}><View style={styles.fill} collapsable={false}>
            <ColumnRoom first={parts.list}>{part => !across && list(part)}</ColumnRoom>
            {SplitColumn && <SplitColumn {...own} fold={0} bar={two && nav.at !== null} keys={can} />}
          </View></Split.Column>
          <Split.Column onDidAppear={talks}><View style={styles.fill} collapsable={false}>
            <ColumnRoom first={parts.chat}>{part => <>
              {across && list(parts.list, [parts.list.box, front === 'chat' && styles.gone])}
              <View key="chat" pointerEvents="box-none" style={styles.fill} collapsable={false}>{across ? chat(parts.chat, parts.chat.box) : chat(two ? { ...part, width: part.width - part.insets.left, hides: true } : part)}</View>
            </>}</ColumnRoom>
            {/* No `keys`: the first column says it for both. */}
            {SplitColumn && <SplitColumn {...own} fold={clear} />}
          </View></Split.Column>
        </Split.Host>
        {SplitSeat && <SplitSeat style={styles.none} />}
      </Screen>
    </ScreenContainer>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1, minWidth: 0, minHeight: 0 }, gone: { display: 'none' }, none: { position: 'absolute', width: 1, height: 1 } })
