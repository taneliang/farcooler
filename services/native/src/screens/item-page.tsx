/// One item of a tab's list, with a page to itself (ov-2216): beside the list, or over it once an iPhone Duo is folded.
/// Its header has the item's key, so it doesn't say the list's name twice.

import { useMemo, useRef, type ComponentRef, type ReactNode } from 'react'
import { ScrollView } from 'react-native'

import { useSelector } from '@farcooler/glacier-core/select/hooks'
import type { State } from '@farcooler/glacier-core/store/store'
import { space } from '../shared/theme'
import { ScrollsAboveKeyboard } from './above-keyboard'
import { Connected } from './Connection'
import { useHeader } from './header'
import { useLeftScroll } from './left-at'
import { useReveals } from './reveal'

const PAGE = { flexGrow: 1, paddingTop: space['3'], paddingBottom: space['6'] }

/// `titled` is what the store says the item is called, undefined until it is read or once it is gone.
export function ItemPage({ topic, titled, title, children }: { topic: string; titled(state: State): string | undefined; title: string; children: ReactNode }): ReactNode {
  const own = useSelector(titled) || title
  useHeader(useMemo(() => ({ title: own }), [own]))
  const page = useRef<ComponentRef<typeof ScrollView>>(null)
  const { onScroll, reveals } = useReveals(y => page.current?.scrollTo({ y, animated: false }))
  const left = useLeftScroll('item-page', page)
  return (
    <ScrollsAboveKeyboard><Connected topic={topic}>
      <ScrollView ref={page} {...left} onScroll={event => { left.onScroll(event); onScroll(event) }} scrollEventThrottle={16} automaticallyAdjustKeyboardInsets testID="item-page" contentContainerStyle={PAGE} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">{reveals(children)}</ScrollView>
    </Connected></ScrollsAboveKeyboard>
  )
}
