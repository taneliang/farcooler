/// One item of a tab's list, with a page to itself (ov-2216): beside the list, or over it once an iPhone Duo is folded.
/// Its header has the item's key, so it doesn't say the list's name twice. A question's answers are kept in view, as on its
/// ticket's page (ov-2362).

import { useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ScrollView, StyleSheet, View } from 'react-native'

import { useSelector } from '@farcooler/glacier-core/select/hooks'
import type { State } from '@farcooler/glacier-core/store/store'
import { space } from '../shared/theme'
import { ScrollsAboveKeyboard } from './above-keyboard'
import { Connected } from './Connection'
import { FootAnswers } from './foot-answers'
import { useHeader } from './header'
import { useLeftScroll } from './left-at'
import { AnswersFoot, AnswersPage } from './long'
import { useReveals } from './reveal'

const PAGE = { flexGrow: 1, paddingTop: space['3'], paddingBottom: space['6'] }
const styles = StyleSheet.create({ fill: { flex: 1, minHeight: 0 } })

/// `titled` is what the store says the item is called, undefined until it is read or once it is gone.
export function ItemPage({ topic, titled, title, children }: { topic: string; titled(state: State): string | undefined; title: string; children: ReactNode }): ReactNode {
  const own = useSelector(titled) || title
  useHeader(useMemo(() => ({ title: own }), [own]))
  const page = useRef<ComponentRef<typeof ScrollView>>(null)
  const { onScroll, reveals } = useReveals(y => page.current?.scrollTo({ y, animated: false }))
  const left = useLeftScroll('item-page', page)
  const [foot] = useState(() => new FootAnswers(PAGE.paddingTop)), start = useRef<ComponentRef<typeof View>>(null)
  const answers = useMemo(() => ({ foot, page: start }), [foot])
  return (
    <ScrollsAboveKeyboard><Connected topic={topic}>
      <View style={styles.fill}>
        <ScrollView ref={page} {...left} onLayout={({ nativeEvent: { layout } }) => foot.sized(layout.height)} onScroll={event => { left.onScroll(event); onScroll(event); foot.scrolled(event.nativeEvent.contentOffset.y) }} scrollEventThrottle={16} automaticallyAdjustKeyboardInsets testID="item-page" contentContainerStyle={PAGE} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          <View ref={start} collapsable={false} onLayout={() => foot.measure?.()}><AnswersPage.Provider value={answers}>{reveals(children)}</AnswersPage.Provider></View>
        </ScrollView>
        <AnswersFoot of={foot} />
      </View>
    </Connected></ScrollsAboveKeyboard>
  )
}
