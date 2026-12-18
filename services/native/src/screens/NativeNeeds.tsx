/// Needs you in React Native primitives (ov-1945): the port of
/// services/web/src/client/glacier/screens/Needs.tsx. It reads the same store
/// through the same selectors and writes through the same actions; only the
/// drawing is new. What the web screen does with keys (J / K, 1–9, R) a phone
/// does with touch: a tap opens an item, its answers are buttons, a reply is
/// written in a native sheet.
///
/// Held as the web screen holds them: the open item by its id, so nothing
/// that arrives moves it; an answer drops the item at once and opens the
/// next; a refused answer comes back with the core's sentence.

import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, LayoutAnimation, Linking, Pressable, StyleSheet, Text, View } from 'react-native'

import type { Entity, NeedAnswer } from '../../../web/src/client/glacier/protocol/messages'
import { sameItems, useGlacier, useSelector, useTopic } from '../../../web/src/client/glacier/select/hooks'
import { ageIn, answersOf, groupSize, lineNeed, needLines, needOf, nextOpen, type NeedsWords } from '../../../web/src/client/glacier/select/needs'
import { useTheme, type Theme } from '../theme'

const LIST = 'needs'
const cannotOpen = (): boolean => false

export interface NativeNeedsProps {
  words: NeedsWords
  onTicket(need: Entity<'need'>): void
  /// The reply sheet, a native form sheet over the list.
  onReply(need: string): void
}

export function NativeNeeds(props: NativeNeedsProps): ReactNode {
  const { words } = props
  const theme = useTheme()
  const { actions, store } = useGlacier()
  useTopic({ kind: 'needs' })
  const lines = useSelector(needLines, sameItems)
  const chosen = useSelector(state => state.ui.active[LIST] ?? null)
  const opening = useSelector(state => state.topics.needs?.status !== 'live')
  const held = useRef<string | null>(null)
  const listed = chosen !== null && lines.some(line => lineNeed(line) === chosen)
  const gone = !listed && held.current !== null && lines.length > 0
  const open = listed ? chosen : gone || !lines.length ? null : lineNeed(lines[0])
  const [refused, setRefused] = useState<string | null>(null)

  useEffect(() => {
    if (open !== null) {
      held.current = open
      actions.activate(LIST, open)
    } else if (!lines.length) held.current = null
  }, [open, lines, actions])

  const show = useCallback((id: string) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
    actions.activate(LIST, id)
  }, [actions])

  const answer = useCallback((need: Entity<'need'>, press: NeedAnswer['press']) => {
    if (press.how === 'open' || press.how === 'changes') return props.onTicket(need)
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut)
    const next = nextOpen(needLines(store.read()), need.id)
    if (next) actions.activate(LIST, next)
    else held.current = null
    setRefused(null)
    void actions.answer(need.id, press).then(ok => { if (!ok) setRefused(need.id) })
  }, [actions, store, props.onTicket])

  const renderItem = useCallback(({ item }: { item: string }) => {
    const id = lineNeed(item)
    return <NeedRow id={id} head={item.startsWith('^')} open={id === open} words={words} theme={theme}
      onChoose={() => show(id)} onAnswer={answer} onTicket={props.onTicket} onReply={() => props.onReply(id)} />
  }, [open, words, theme, show, answer, props.onTicket, props.onReply])

  const styles = stylesFor(theme)
  if (opening && !lines.length) return <View style={styles.center}><ActivityIndicator /><Text style={styles.muted}>{words.opening}</Text></View>
  if (!lines.length) return <View style={styles.center}><Text style={styles.muted}>{words.empty}</Text></View>
  return (
    <View style={styles.screen}>
      {refused && <Text style={styles.note} accessibilityRole="alert">{words.refused}</Text>}
      {gone && <Text style={styles.note}>{words.gone}</Text>}
      <FlatList
        data={lines}
        keyExtractor={lineNeed}
        renderItem={renderItem}
        extraData={open}
        accessibilityLabel={words.label}
        contentInsetAdjustmentBehavior="automatic"
        keyboardDismissMode="on-drag"
      />
    </View>
  )
}

interface RowProps {
  id: string
  head: boolean
  open: boolean
  words: NeedsWords
  theme: Theme
  onChoose(): void
  onAnswer(need: Entity<'need'>, press: NeedAnswer['press']): void
  onTicket(need: Entity<'need'>): void
  onReply(): void
}

/// One item: renders when it changes, opens or closes.
const NeedRow = memo(function NeedRow(props: RowProps): ReactNode {
  const need = useSelector(useCallback(needOf(props.id), [props.id]))
  const styles = stylesFor(props.theme)
  if (!need) return null
  const glyph = need.glyph === 'ask' ? props.theme.ask : props.theme.textFaint
  return (
    <View>
      {props.head && <GroupHead group={need.group} title={need.groupTitle} styles={styles} />}
      <View style={props.open ? styles.card : undefined}>
        <Pressable onPress={props.onChoose} style={({ pressed }) => [styles.line, pressed && !props.open && styles.pressed]}
          accessibilityRole="button" accessibilityState={{ expanded: props.open }}>
          <View style={[styles.glyph, { borderColor: glyph, backgroundColor: need.glyph === 'ask' ? glyph : 'transparent' }]} />
          <Text style={styles.title} numberOfLines={props.open ? undefined : 1}>{need.title}</Text>
          {need.meta && <Text style={styles.meta}>{need.meta}</Text>}
          <Age since={need.since} ages={props.words.ages} styles={styles} />
        </Pressable>
        {props.open && <OpenItem need={need} {...props} styles={styles} />}
      </View>
    </View>
  )
})

function Age({ since, ages, styles }: { since: number; ages: NeedsWords['ages']; styles: Styles }): ReactNode {
  const { clock } = useGlacier()
  const text = useSyncExternalStore(clock.onMinute, () => ageIn(ages, since, Date.now()))
  return <Text style={styles.age}>{text}</Text>
}

function GroupHead(props: { group: string; title: string; styles: Styles }): ReactNode {
  const size = useSelector(useCallback(groupSize(props.group), [props.group]))
  return <View style={props.styles.head}><Text style={props.styles.headText}>{props.title}</Text><Text style={props.styles.headCount}>{size}</Text></View>
}

function OpenItem(props: RowProps & { need: Entity<'need'>; styles: Styles }): ReactNode {
  const { need, words, styles } = props
  const offered = answersOf(need, cannotOpen)
  const paragraphs = need.body.split(/\n\s*\n/).filter(p => p.trim())
  return (
    <View style={styles.body}>
      <Text style={styles.about}>
        {need.about}
        {need.ticket && <Text style={styles.ref} onPress={() => props.onTicket(need)}>{' '}{need.ticket}{need.ticketTitle ? ` · ${need.ticketTitle}` : ''}</Text>}
      </Text>
      {paragraphs.map((paragraph, i) => <Text key={i} style={styles.text}>{paragraph}</Text>)}
      <View style={styles.answers}>
        {offered.map(answer => (
          <Pressable key={answer.id} onPress={() => props.onAnswer(need, answer.press)} accessibilityRole="button"
            style={({ pressed }) => [styles.button, answer.primary ? styles.primary : styles.secondary, pressed && styles.buttonPressed]}>
            <Text style={[styles.buttonText, answer.primary && styles.primaryText, answer.destructive && styles.destructiveText]}>{answer.title}</Text>
          </Pressable>
        ))}
        {need.link && (
          <Pressable onPress={() => void Linking.openURL(need.link!)} style={[styles.button, styles.secondary]} accessibilityRole="link">
            <Text style={styles.buttonText}>{words.onGitHub}</Text>
          </Pressable>
        )}
        {need.reply && (
          <Pressable onPress={props.onReply} style={[styles.button, styles.ghost]} accessibilityRole="button">
            <Text style={styles.buttonText}>{words.reply}</Text>
          </Pressable>
        )}
      </View>
    </View>
  )
}

type Styles = ReturnType<typeof stylesFor>
const cache = new WeakMap<Theme, ReturnType<typeof make>>()
const stylesFor = (theme: Theme) => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bgPanel },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, backgroundColor: t.bgPanel },
  muted: { color: t.textMuted, fontSize: 15 },
  note: { color: t.text, backgroundColor: t.bgCard, padding: 12, fontSize: 14 },
  head: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingTop: 18, paddingBottom: 6 },
  headText: { color: t.textMuted, fontSize: 13, fontWeight: '600' },
  headCount: { color: t.textFaint, fontSize: 13 },
  line: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  pressed: { backgroundColor: t.bgSelected },
  glyph: { width: 10, height: 10, borderRadius: 5, borderWidth: 1.5 },
  title: { flex: 1, color: t.text, fontSize: 16 },
  meta: { color: t.textMuted, fontSize: 13 },
  age: { color: t.textFaint, fontSize: 13, fontVariant: ['tabular-nums'] },
  card: { backgroundColor: t.bgCard, paddingBottom: 14 },
  body: { gap: 10, paddingLeft: 38, paddingRight: 16 },
  about: { color: t.textMuted, fontSize: 14 },
  ref: { color: t.textMuted, textDecorationLine: 'underline' },
  text: { color: t.text, fontSize: 15, lineHeight: 21 },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4 },
  button: { height: 40, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { opacity: 0.7 },
  primary: { backgroundColor: t.accent },
  secondary: { backgroundColor: t.bgPanel, borderWidth: StyleSheet.hairlineWidth, borderColor: t.borderStrong },
  ghost: { backgroundColor: 'transparent' },
  buttonText: { color: t.text, fontSize: 15, fontWeight: '500' },
  primaryText: { color: t.onAccent },
  destructiveText: { color: t.dangerText },
})
