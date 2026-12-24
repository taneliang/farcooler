/// Needs you on the web (ov-2005): services/native's screen through
/// react-native-web, with the web's kit for what a browser draws its own way.
///
/// - The list is VirtualList: one tab stop with J / K, the arrows and Enter,
///   `listbox` and `aria-activedescendant` for a screen reader, and only the
///   rows in view in the DOM.
/// - The glyph is the system's status glyph from the sprite, and the loading
///   rows are its skeleton.
///
/// The props are the screen's, less the kit.

// First: where react-native-web writes its CSS, before it loads.
import '../components/rnw/sheet'

import { useImperativeHandle, useRef, type ReactNode } from 'react'

import { rowHeight } from '@farcooler/glacier-core/select/layout'
import { useTouch } from '@farcooler/screens/touch'
import { Needs as Screen, type NeedsKit, type NeedsListProps, type NeedsProps as ScreenProps } from '@farcooler/screens/Needs'
import { Skeleton, StatusGlyph, type Status } from '../../ui'
import { claimFocus, giveFocus } from '../components/list/claim'
import { VirtualList } from '../components/list/VirtualList'

export type { NeedsNote } from '@farcooler/screens/Needs'
export type NeedsProps = Omit<ScreenProps, 'kit'>

function List(props: NeedsListProps): ReactNode {
  const list = useRef<HTMLDivElement | null>(null)
  const touch = useTouch()
  useImperativeHandle(props.handle, () => ({
    claim: () => { if (list.current) claimFocus(list.current) },
    give: () => { if (list.current) giveFocus(list.current) },
    idle: () => !!list.current && list.current.ownerDocument.activeElement === list.current.ownerDocument.body,
  }), [])
  return (
    <VirtualList label={props.label} idPrefix="g-needs" entry listRef={list} count={props.count} keyOf={props.keyOf} row={props.row}
      estimate={rowHeight(false, touch)} activeKey={props.activeKey} onActive={key => props.onActive(key)} onOpen={props.onOpen} />
  )
}

const KIT: NeedsKit = Object.freeze({
  List,
  Glyph: ({ status }: { status: Status }) => <StatusGlyph status={status} />,
  Loading: ({ label }: { label: string }) => <Skeleton rows={4} label={label} />,
  // The page is below its head already, and glacier.css draws each note where it is.
  Notes: ({ children }: { children: ReactNode }) => children,
})

export function Needs(props: NeedsProps): ReactNode {
  return <Screen {...props} kit={KIT} />
}
