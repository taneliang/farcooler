/// The list check (ov-2088): a Board of 600 live tickets, drawn by the app's
/// FlatList (`rows-list`) or by the system's own list through @expo/ui
/// (`rows-native`: SwiftUI's List, Compose's LazyColumn), while a ticket
/// changes twice a second. The line under it says what the list draws
/// (rows-board.ts); scripts/parts-walk.mjs and scripts/ios-frame scroll it and
/// hold it to ov-1754's counts. In a test build only (index.ts).

import { useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'

import type { Changes } from '@farcooler/glacier-core/protocol/messages'
import { MemoryRunner } from '@farcooler/glacier-core/protocol/memory'
import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
import { age } from '../age'
import { useCore } from '../core/CoreProvider'
import { boardRead, WORKSPACE } from '../fixture'
import { nativeGlacier } from '../glacier'
import { boardKit } from '../screens/board-kit'
import { Board, type BoardKit, type BoardWords } from '../shared/Board'
import { useTheme } from '../shared/theme'
import { NativeRows } from './NativeRows'
import { note } from './note'
import { manyTickets, RowCounts } from './rows-board'

const TICKETS = 600
const EVERY = 500

function Counted({ line, counts, children }: { line: string; counts: RowCounts; children: ReactNode }): ReactNode {
  useEffect(() => counts.made(line), [counts, line])
  return children
}

/// The app's own kit, with each row counted, or the same with the system's list.
const kitFor = (native: boolean, counts: RowCounts, age: (ms: number) => string): BoardKit => ({
  ...boardKit,
  List: native
    ? props => <NativeRows lines={props.lines} label={props.label} onOpen={props.onOpen} made={counts.made} age={age} />
    : props => <Listed {...props} counts={counts} />,
})
function Listed({ counts, ...props }: ComponentProps<BoardKit['List']> & { counts: RowCounts }): ReactNode {
  const { lines, row } = props
  const counted = useMemo(() => (i: number, active: boolean) => <Counted line={lines[i]} counts={counts}>{row(i, active)}</Counted>, [lines, row, counts])
  return <boardKit.List {...props} row={counted} />
}

interface Made { board: Changes; words: BoardWords }

function Rows({ native, run }: { native: boolean; run: boolean }): ReactNode {
  const core = useCore()
  const t = useTheme()
  const [made, setMade] = useState<Made | string | null>(null)
  useEffect(() => {
    Promise.all([core.board(JSON.stringify(boardRead(Date.now()))), core.boardWords()]).then(
      ([board, words]) => setMade({ board: (JSON.parse(board) as { changes: Changes }).changes, words: JSON.parse(words) as BoardWords }),
      e => setMade(String(e)))
  }, [core])
  if (made === null) return null
  if (typeof made === 'string') return <Text style={{ color: t.dangerText }}>{made}</Text>
  return <Live made={made} native={native} run={run} />
}

function Live({ made, native, run }: { made: Made; native: boolean; run: boolean }): ReactNode {
  const { runner, glacier, counts, counted, kit } = useMemo(() => {
    const { changes, tickets } = manyTickets(made.board, TICKETS, Date.now())
    const runner = new MemoryRunner()
    runner.push({ kind: 'board', workspace: WORKSPACE }, changes)
    // No minutes: one draws every age, which would count as a change's rows.
    const glacier = { ...nativeGlacier(runner), clock: { onMinute: () => () => {} } }
    const counts = new RowCounts(native ? 'native' : 'list', tickets, () => performance.now())
    // One function throughout, as the app's `age` is: the rows are told apart by what they ask.
    const counted = (ms: number): string => { counts.drawn(ms); return age(ms) }
    return { runner, glacier, counts, counted, kit: kitFor(native, counts, counted) }
  }, [made, native])
  useEffect(() => () => glacier.dispose(), [glacier])
  return (
    <GlacierContext.Provider value={glacier}>
      {/* Where the walk swipes (scripts/parts-walk.mjs): beside a list this page is in the second column. */}
      <View testID="rows-box" collapsable={false} style={styles.fill}>
        <Board workspace={WORKSPACE} title="" words={made.words} kit={kit} age={counted} tab={null} onTab={nothing} narrow onOpen={nothing} />
      </View>
      {run && <Saying counts={counts} runner={runner} />}
    </GlacierContext.Provider>
  )
}

/// Changes a ticket every half second and says what that drew. Apart from the list, so saying it draws no row.
function Saying({ counts, runner }: { counts: RowCounts; runner: MemoryRunner }): ReactNode {
  const t = useTheme()
  const [said, setSaid] = useState('')
  useEffect(() => {
    let v = 1, frame = 0, was: number | null = null
    const tick = (at: number): void => {
      if (was !== null) counts.frame(at - was)
      was = at
      frame = requestAnimationFrame(tick)
    }
    // The first rows are timed apart, so the frames count from after them.
    const settled = setTimeout(() => { frame = requestAnimationFrame(tick) }, 2000)
    let count: (() => void) | null = null
    const timer = setInterval(() => {
      count?.()
      const now = counts.said()
      setSaid(JSON.stringify(now))
      void note('parts: rows', now)
      count = counts.change(ticket => {
        v++
        runner.push({ kind: 'board', workspace: WORKSPACE }, { ticket: { put: [{ ...ticket, v, title: `${ticket.title} (${v})` }] } })
      })
    }, EVERY)
    return () => { clearTimeout(settled); clearInterval(timer); cancelAnimationFrame(frame) }
  }, [counts, runner])
  return <Text testID="rows-said" maxFontSizeMultiplier={1} style={[styles.said, { color: t.textMuted, backgroundColor: t.bgPanel }]}>{said}</Text>
}

const nothing = (): void => {}

export const RowsList = ({ run }: { run: boolean }): ReactNode => <Rows native={false} run={run} />
export const RowsNative = ({ run }: { run: boolean }): ReactNode => <Rows native run={run} />

const styles = StyleSheet.create({ fill: { flex: 1 }, said: { fontSize: 9, padding: 8 } })
