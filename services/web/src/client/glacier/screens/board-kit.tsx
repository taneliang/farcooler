/// The Board on the web (ov-2071): services/native's screen through
/// react-native-web, with the web's kit for what a browser draws its own way:
/// VirtualList (one tab stop, J / K, `listbox`), the system's tabs, the
/// sprite's status glyph and the skeleton.
///
/// The props are the screen's, less the kit.

// First: where react-native-web writes its CSS, before it loads.
import '../components/rnw/sheet'

import { useCallback, type ComponentProps, type ReactNode } from 'react'

import { Board as Screen, type BoardKit, type BoardListProps, type BoardProps as ScreenProps } from '@farcooler/screens/Board'
import { Skeleton, StatusGlyph, Tabs } from '../../ui'
import { VirtualList } from '../components/list/VirtualList'

export type { BoardWords } from '@farcooler/screens/Board'
export type BoardProps = Omit<ScreenProps, 'kit'>

function List(props: BoardListProps): ReactNode {
  const { lines, heads, row } = props
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const pin = useCallback((top: number) => {
    const next = heads.findIndex(at => at > top)
    const at = (next < 0 ? heads.length : next) - 1
    return at < 0 ? null : { head: row(heads[at], false), from: heads[at], to: heads[at + 1] ?? lines.length }
  }, [heads, row, lines])
  return (
    <VirtualList label={props.label} idPrefix="g-board" entry count={lines.length} keyOf={keyOf} row={row} pin={pin} rowHeight={props.rowHeight}
      activeKey={props.activeKey} onActive={props.onActive} onOpen={props.onOpen} onNearEnd={props.onNearEnd} nextPage={props.nextPage} />
  )
}

const KIT: BoardKit = Object.freeze({
  List,
  Tabs: ({ items, ...props }: ComponentProps<BoardKit['Tabs']>) => <Tabs {...props} items={[...items]} />,
  Glyph: StatusGlyph,
  Loading: ({ label }: { label: string }) => <Skeleton rows={8} label={label} />,
})

export function Board(props: BoardProps): ReactNode {
  return <Screen {...props} kit={KIT} />
}
