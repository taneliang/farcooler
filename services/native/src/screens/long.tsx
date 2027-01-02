/// A question on its ticket's page (ov-2362). A long one shows its first part, with a way to all of it. Its answers are in
/// view for as long as it is being read: where their own place is further down the page, they are at its foot too.

import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { StyleSheet, useWindowDimensions, View } from 'react-native'

import { MARK, wordsAt } from '../shared/group'
import { space, useTheme } from '../shared/theme'
import { READ_ALL } from '../shared/words'
import { Edge, FADE } from './faded'
import type { FootAnswers } from './foot-answers'
import { KitButton } from './kit-button'

/// About as much as leaves the answers in view on the open iPhone Duo's side, which is the least a page with columns has.
const LINES = 10
/// What is only this much longer is shown whole: the button would take the room of it.
const NEARLY = 2
/// The questions whose whole text was asked for, for as long as the app runs: folding an iPhone Duo makes the page again.
const whole = new Set<string>()

/// `from` is where its words start, which the button's do too.
export function Long({ id, from = wordsAt(MARK), children }: { id: string; from?: number; children: ReactNode }): ReactNode {
  const t = useTheme(), { fontScale } = useWindowDimensions()
  const [all, setAll] = useState(() => whole.has(id))
  const [tall, setTall] = useState<number | null>(null)
  const line = t.type.body.lineHeight * Math.max(1, fontScale), most = Math.round(LINES * line)
  const folds = !all && tall !== null && tall > most + NEARLY * line
  return (
    <View>
      {/* Short until it is known to be, so that a long one is never drawn whole first. */}
      <View testID="need-words" style={(folds || (!all && tall === null)) && [styles.folded, { maxHeight: most }]}>
        <View style={styles.whole} onLayout={({ nativeEvent: { layout } }) => { if (layout.height) setTall(layout.height) }}>{children}</View>
        {folds && <Edge at="bottom" on={t.bgCard} />}
      </View>
      {folds && <View style={[styles.more, { marginLeft: from - space['4'] }]}><KitButton id="need-all" variant="ghost" label={READ_ALL} onPress={() => { whole.add(id); setAll(true) }} /></View>}
    </View>
  )
}

/// The page that keeps them in view. `page` is the view that starts it, and has the question in it.
export const AnswersPage = createContext<{ foot: FootAnswers; page: RefObject<ComponentRef<typeof View> | null> } | null>(null)

export function Answers({ foot: again, children }: { foot: ReactNode; children: ReactNode }): ReactNode {
  const on = useContext(AnswersPage), box = useRef<ComponentRef<typeof View>>(null)
  const measure = (): void => {
    if (on?.page.current) box.current?.measureLayout(on.page.current, (_x, y, _width, height) => on.foot.at(y + height))
  }
  // With each draw: they may be off now, or say why.
  useEffect(() => { on?.foot.say(again || null) })
  useEffect(() => {
    if (!on) return
    on.foot.measure = measure
    measure()
    return () => { on.foot.measure = null; on.foot.say(null) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `measure` reads only refs and `on`
  }, [on])
  return <View ref={box} onLayout={measure} style={styles.answers}>{children}</View>
}

export function AnswersFoot({ of }: { of: FootAnswers }): ReactNode {
  const t = useTheme(), answers = useSyncExternalStore(of.subscribe, of.shown, of.shown)
  return answers && (
    <View testID="answers-foot" onLayout={({ nativeEvent: { layout } }) => of.took(layout.height)} style={[styles.foot, { backgroundColor: t.bgPanel, paddingHorizontal: t.edge }]}>
      <View style={styles.over}><Edge at="bottom" /></View>
      {answers}
    </View>
  )
}

const styles = StyleSheet.create({
  folded: { overflow: 'hidden' },
  whole: { flexShrink: 0 },
  more: { flexDirection: 'row' },
  answers: { gap: space['3'] },
  foot: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingVertical: space['2'], gap: space['1'] },
  over: { position: 'absolute', left: 0, right: 0, top: -FADE, height: FADE, pointerEvents: 'none' },
})
