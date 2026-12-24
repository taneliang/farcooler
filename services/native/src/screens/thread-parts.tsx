/// What a thread is drawn from in the app: the orchestrator pane's
/// (NativeOrchestrator.tsx, ov-1981) and a ticket's page (ticket-kit.tsx,
/// ov-2072): an agent's Markdown, a question's card, the status glyph, the
/// message box, and how a list keeps its place as the window turns.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Linking, Pressable, StyleSheet, TextInput, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import type { Entity, NeedAnswer, Press } from '@farcooler/glacier-core/protocol/messages'
import type { Compose } from '@farcooler/glacier-core/select/compose'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { needOf, primaryQuestion, refusalOf, sent, type ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { offsetOf, placeAt, type Place } from '../pane'
import { blocks, type Span } from '../prose'
import { Icon } from '../icons/Icon'
import { Text } from '../shared/text'
import { space, type Theme } from '../shared/theme'
import { AttachButton, Waiting } from './attaching'

/// What a question's card is told by the thread around it.
export interface Asking {
  words: ThreadWords
  /// The workspace whose newest question holds the window's one primary; none for every one's.
  workspace?: string
  styles: Styles
  theme: Theme
  openOnNeeds(need: Entity<'need'>): boolean
  onOpenNeeds(need: Entity<'need'>): void
  /// Where it is open, when that isn't Needs you.
  openWhere?(need: Entity<'need'>): string | undefined
  onReply(need: Entity<'need'>): void
  age(ms: number): string
  notTaken(refusal: Refusal): string
  /// The page beside the pane has the window's one primary, so no answer here is filled.
  pagePrimary?: boolean
  /// A question here starts or stops holding it.
  onPrimary?(held: boolean): void
  /// A ticket's page: an answer that sends nothing opens one of its tabs, when it has that one.
  hasPlace?(press: Press): boolean
  onPlace?(press: Press): void
}

/// An answer that only opens something: the agent's terminal, or a review's changes.
const place = (press: Press): press is Extract<Press, { how: 'open' | 'changes' }> => press.how === 'open' || press.how === 'changes'

/// The message box and what sends it. `instead` is drawn in Send's place (Stop, while the orchestrator works).
/// `files`, its words, says files can wait beside the message (ov-2112), and `attach` that more can be added.
export function MessageBox(props: {
  compose: Compose<ComponentRef<typeof TextInput>>; label: string; sendLabel: string; disabled?: boolean; editable?: boolean; instead?: ReactNode
  files?: ThreadWords; attach?: boolean; testID: string; styles: Styles; theme: Theme
}): ReactNode {
  const { compose: { draftKey, draft, box, submit }, styles, theme, label, files: words } = props
  const { actions } = useGlacier()
  const waiting = draft.files ?? []
  const off = !!props.disabled || (!draft.text.trim() && !waiting.length)
  return (
    <View style={styles.composing}>
      {words && <Waiting draftKey={draftKey} files={waiting} words={words} />}
      <View style={styles.composer}>
        {words && props.attach && <AttachButton draftKey={draftKey} words={words} disabled={props.editable === false} testID={`${props.testID}-attach`} />}
        <TextInput ref={box} testID={`${props.testID}-box`} style={styles.box} value={draft.text} onChangeText={text => actions.draft(draftKey, { text, pasted: [], notSent: false })}
          placeholder={label} placeholderTextColor={theme.placeholder} accessibilityLabel={label} editable={props.editable} multiline submitBehavior="newline" enterKeyHint="send" />
        {props.instead ?? (
          <Pressable onPress={submit} accessibilityRole="button" accessibilityLabel={props.sendLabel} testID={`${props.testID}-send`}
            disabled={off || draft.sending} style={[styles.send, off && styles.off]}>
            {draft.sending ? <ActivityIndicator color={theme.onAccent} /> : <Icon of="arrow-up" like={styles.sendMark} maxFontSizeMultiplier={1.3} />}
          </Pressable>
        )}
      </View>
    </View>
  )
}

/// How long after a turn the rows go on wrapping to the new width.
const SETTLE_MS = 600
const PAD = 12
export const threadPad = { paddingVertical: PAD }

/// The list's place in the thread, held while the rows wrap to a new width: the line at the top of the view stays there.
/// At the newest line there is nothing to hold, since the list is inverted.
///
/// `shown` is false while the list is kept behind another tab, and its place is put back as it shows again. The list
/// can't find that out: a browser gives a hidden one no size, but React Native lays nothing out under `display: none`,
/// so it hears of no change, and once shown has the size it had (ov-2168).
export function useKeptPlace(lines: readonly string[], shown: boolean) {
  const ref = useRef<FlatList<string>>(null)
  const heights = useRef(new Map<string, number>()).current
  const now = useRef({ lines, offset: 0, height: 0, width: 0, hidden: false, away: !shown, place: null as Place | null, holding: null as ReturnType<typeof setTimeout> | null })
  now.current.lines = lines
  const settle = useCallback(() => {
    const at = now.current
    if (!at.holding || !at.place) return
    const top = offsetOf(at.lines, heights, at.place)
    if (top !== null) ref.current?.scrollToOffset({ offset: Math.max(0, top + PAD - at.height), animated: false })
  }, [heights])
  const release = useCallback(() => {
    if (now.current.holding) clearTimeout(now.current.holding)
    now.current.holding = null
  }, [])
  useEffect(() => release, [release])
  const hold = useCallback(() => {
    release()
    now.current.holding = setTimeout(() => {
      settle()
      now.current.holding = null
    }, SETTLE_MS)
    settle()
  }, [release, settle])
  // Before it is drawn. Where it scrolls meanwhile, or as it goes and comes, is the system's doing and not the person's.
  useLayoutEffect(() => {
    const at = now.current
    if (shown && at.away && at.place) hold()
    at.away = !shown
  }, [shown, hold])
  const onScroll = useCallback(({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const at = now.current
    // A size not heard of yet is a turn under way: this scroll is the list's own, not the person's.
    if (at.holding || at.hidden || at.away || !e.layoutMeasurement.width || Math.abs(e.layoutMeasurement.width - at.width) > 1) return
    at.offset = e.contentOffset.y
    at.place = at.offset > 2 ? placeAt(at.lines, heights, at.offset + at.height - PAD) : null
  }, [heights])
  const onLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    const at = now.current
    // A browser's list with no size loses its scroll, so the place is put back when it has one again.
    if (!layout.width || !layout.height) { at.hidden = true; return }
    const turned = at.hidden || (at.width !== 0 && (layout.width !== at.width || layout.height !== at.height))
    Object.assign(at, { width: layout.width, height: layout.height, hidden: false })
    if (turned && at.place) hold()
  }, [hold])
  const measured = useCallback((line: string, { nativeEvent: { layout } }: LayoutChangeEvent) => {
    if (!layout.height || heights.get(line) === layout.height) return
    heights.set(line, layout.height)
    settle()
  }, [heights, settle])
  const list = useMemo(() => ({ ref, onScroll, onLayout, onContentSizeChange: settle, onScrollBeginDrag: release, scrollEventThrottle: 16 }), [onScroll, onLayout, settle, release])
  return { list, measured }
}

export function Prose({ text, styles }: { text: string; styles: Styles }): ReactNode {
  const drawn = useMemo(() => blocks(text), [text])
  return (
    <View style={styles.prose}>
      {drawn.map((block, i) => {
        if (block.kind === 'code') return <Text key={i} style={styles.pre} selectable>{block.text}</Text>
        const inline = <Inline spans={block.spans} styles={styles} />
        if (block.kind === 'head') return <Text key={i} style={[styles.text, styles.strong]} accessibilityRole="header">{inline}</Text>
        if (block.kind === 'item') return <View key={i} style={styles.item}><Text style={styles.text}>{block.mark}</Text><Text style={[styles.text, styles.flex]} selectable>{inline}</Text></View>
        return <Text key={i} style={[styles.text, block.kind === 'quote' && styles.quote]} selectable>{inline}</Text>
      })}
    </View>
  )
}

function Inline({ spans, styles }: { spans: Span[]; styles: Styles }): ReactNode {
  return spans.map((span, i) => {
    // Only a web address is opened: anything else the agent wrote is drawn as text.
    const web = span.href && /^https?:\/\//.test(span.href) ? span.href : undefined
    return (
      <Text key={i} style={[span.code && styles.code, span.strong && styles.strong, span.em && styles.em, web && styles.link]}
        onPress={web ? () => void Linking.openURL(web) : undefined}>{span.text}</Text>
    )
  })
}

/// A question: the thread's one filled card, with its answers. The newest
/// card's marked answer is filled (the window's one primary); while Needs you
/// beside the pane has it open it shrinks to one line, so the window draws it
/// once. An answer drops it from the store, which clears both places; a
/// refused one is back, saying so.
export function Question({ id, shared }: { id: string; shared: Asking }): ReactNode {
  const { actions } = useGlacier()
  const need = useSelector(useMemo(() => needOf(id), [id]))
  const primary = useSelector(useMemo(() => primaryQuestion(shared.openOnNeeds, shared.workspace), [shared.openOnNeeds, shared.workspace])) === id && !shared.pagePrimary
  const refusal = useSelector(useMemo(() => refusalOf(id), [id]))
  const [answering, setAnswering] = useState<string | null>(null)
  useEffect(() => { if (refusal) setAnswering(null) }, [refusal])
  const { styles, onPlace, onPrimary } = shared
  const holds = primary && !!need && !shared.openOnNeeds(need)
  useEffect(() => {
    if (!holds) return
    onPrimary?.(true)
    return () => onPrimary?.(false)
  }, [holds, onPrimary])
  if (!need) return null
  // On its ticket's page an answer that sends nothing opens a tab there, and a question with nothing to press is still said.
  const answers = !onPlace ? sent(need) : need.answers.filter(({ press }) => !place(press) || shared.hasPlace?.(press))
  if (!answers.length && !onPlace) return null
  if (shared.openOnNeeds(need)) {
    return (
      <Pressable onPress={() => shared.onOpenNeeds(need)} accessibilityRole="button" style={({ pressed }) => [styles.live, pressed && styles.pressed]}>
        <Glyph glyph="ask" theme={shared.theme} />
        <Text style={[styles.text, styles.flex]} numberOfLines={1}>{need.who}: {need.text}</Text>
        <Text style={[styles.time, styles.beside]}>{shared.openWhere?.(need) ?? shared.words.openOnNeeds}</Text>
      </Pressable>
    )
  }
  const answer = async (option: NeedAnswer): Promise<void> => {
    const { press } = option
    if (place(press)) return onPlace?.(press)
    setAnswering(option.id)
    // On success the card goes with the item; on a refusal it is back, and its buttons with it.
    if (!(await actions.answer(need.id, press))) setAnswering(null)
  }
  return (
    <View style={styles.card} accessibilityLabel={need.who ?? `${need.about} ${need.key}`}>
      <View style={styles.cardHead}>
        <Glyph glyph="ask" theme={shared.theme} />
        <Text style={[styles.muted, styles.beside, styles.flex]} numberOfLines={1}>{need.who ?? `${need.about} ${need.key}`}</Text>
        <Text style={[styles.time, styles.beside]}>{shared.age(need.since)}</Text>
      </View>
      <Text style={styles.text}>{need.text}</Text>
      {need.detail && <Text style={styles.muted}>{need.detail}</Text>}
      <View style={styles.answers}>
        {answers.map(option => {
          const filled = primary && option.marked
          return (
            <Pressable key={option.id} onPress={() => void answer(option)} disabled={answering !== null} accessibilityRole="button"
              style={({ pressed }) => [styles.button, filled ? styles.primary : styles.secondary, pressed && styles.buttonPressed, answering !== null && answering !== option.id && styles.off]}>
              {answering === option.id ? <ActivityIndicator color={filled ? shared.theme.onAccent : shared.theme.text} />
                : <Text style={[styles.buttonText, filled && styles.primaryText, option.destructive && styles.endsText]}>{option.title}</Text>}
            </Pressable>
          )
        })}
        {(!onPlace || need.reply) && <Pressable onPress={() => shared.onReply(need)} accessibilityRole="button" style={[styles.button, styles.ghost]}>
          <Text style={styles.buttonText}>{shared.words.reply}</Text>
        </Pressable>}
      </View>
      {refusal && <Text style={styles.dangerText} accessibilityRole="alert">{shared.notTaken(refusal)}</Text>}
    </View>
  )
}

/// The core's status glyph: a ring that fills as the agent goes on, a dot when it asks, is done or failed.
export function Glyph({ glyph, progress, theme }: { glyph: Entity<'agent'>['glyph']; progress?: number; theme: Theme }): ReactNode {
  const color = glyph === 'ask' ? theme.warn : glyph === 'fail' ? theme.danger : glyph === 'done' ? theme.ok : glyph === 'run' ? theme.accent : theme.textFaint
  return (
    <View style={[glyphStyle.ring, { marginTop: (theme.type.body.lineHeight - 12) / 2, borderColor: color, backgroundColor: glyph === 'run' || glyph === 'todo' ? 'transparent' : color }]}>
      {glyph === 'run' && progress !== undefined && <View style={[glyphStyle.fill, { backgroundColor: color, height: `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%` }]} />}
    </View>
  )
}

const glyphStyle = StyleSheet.create({
  ring: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, overflow: 'hidden', justifyContent: 'flex-end' },
  fill: { width: '100%' },
})

export type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
export const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  pane: { flex: 1, backgroundColor: t.bgPanel },
  local: { ...t.type.meta, color: t.text, paddingHorizontal: t.edge, paddingVertical: space['2'], backgroundColor: t.bgCard },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  row: { paddingHorizontal: t.edge, paddingVertical: space['2'], gap: space['1'] },
  text: { ...t.type.body, color: t.text },
  muted: { ...t.type.meta, color: t.textMuted },
  notice: { ...t.type.detail, color: t.textMuted, fontStyle: 'italic' },
  note: { ...t.type.small, color: t.textFaint, alignSelf: 'flex-end' },
  time: { ...t.type.meta, color: t.textFaint, fontVariant: ['tabular-nums'] },
  // Level with a line of `text` beside it.
  beside: { lineHeight: t.type.body.lineHeight },
  turnRow: { paddingHorizontal: t.edge, paddingVertical: space['2'], alignItems: 'flex-end', gap: space['0'] },
  turn: { backgroundColor: t.bgCard, borderRadius: t.radius.bubble, paddingHorizontal: space['3'], paddingVertical: space['2'], maxWidth: '88%' },
  turnText: { ...t.type.body, color: t.text },
  prose: { gap: space['2'] },
  item: { flexDirection: 'row', gap: space['2'], paddingLeft: space['1'] },
  quote: { color: t.textMuted, borderLeftWidth: 3, borderLeftColor: t.borderStrong, paddingLeft: space['3'] },
  code: { fontFamily: t.type.mono.fontFamily, fontSize: t.type.mono.fontSize, backgroundColor: t.fill },
  strong: { fontWeight: '600' },
  em: { fontStyle: 'italic' },
  link: { color: t.accentText, textDecorationLine: 'underline' },
  pre: { ...t.type.monoSmall, color: t.text, backgroundColor: t.fill, borderRadius: t.radius.code, padding: space['3'] },
  add: { color: t.diffAdd },
  del: { color: t.diffDel },
  file: { ...t.type.meta, color: t.textMuted },
  tool: { flexDirection: 'row', alignItems: 'center', gap: space['3'], minHeight: 28 },
  toolMark: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  toolText: { ...t.type.detail, flex: 1, color: t.textMuted },
  detail: { gap: space['2'], paddingLeft: space['5'], paddingTop: space['1'] },
  detailName: { ...t.type.small, color: t.textMuted, fontWeight: '600' },
  live: { flexDirection: 'row', alignItems: 'flex-start', gap: space['3'], paddingHorizontal: t.edge, paddingVertical: space['2'], minHeight: t.touch },
  pressed: { backgroundColor: t.bgPressed },
  card: { marginHorizontal: t.edge, marginVertical: space['2'], padding: space['4'], gap: space['2'], borderRadius: t.radius.group, backgroundColor: t.bgCard },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space['3'] },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'], paddingTop: space['1'] },
  button: { minHeight: t.touch, paddingHorizontal: space['4'], paddingVertical: space['2'], borderRadius: t.radius.control, alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { opacity: 0.7 },
  primary: { backgroundColor: t.accent },
  secondary: { backgroundColor: t.fill },
  ghost: { backgroundColor: 'transparent' },
  buttonText: { ...t.type.button, color: t.text },
  primaryText: { color: t.onAccent },
  dangerText: { ...t.type.detail, color: t.dangerText },
  // Over `buttonText`, at its size.
  endsText: { color: t.dangerText },
  off: { opacity: 0.45 },
  first: { flex: 1, justifyContent: 'center', padding: space['6'], gap: space['3'] },
  firstText: { ...t.type.body, color: t.text },
  ask: { borderRadius: t.radius.group, paddingHorizontal: space['4'], paddingVertical: space['3'], backgroundColor: t.bgCard },
  askText: { ...t.type.body, color: t.text },
  seat: { paddingHorizontal: t.edge, paddingVertical: space['4'], gap: space['2'], borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  doing: { ...t.type.meta, color: t.textFaint, paddingHorizontal: t.edge, paddingBottom: space['2'] },
  notSent: { flexDirection: 'row', alignItems: 'center', gap: space['2'], paddingHorizontal: t.edge, paddingVertical: space['2'] },
  notSentText: { ...t.type.detail, flex: 1, color: t.dangerText },
  composing: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: space['2'], paddingHorizontal: t.edge, paddingVertical: space['2'] },
  box: { flex: 1, minHeight: 44, maxHeight: 160, borderRadius: t.radius.box, paddingHorizontal: space['4'], paddingTop: 10, paddingBottom: 10, fontSize: t.type.body.fontSize, color: t.text, backgroundColor: t.bgCard },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: t.accent },
  sendMark: { color: t.onAccent, fontSize: 18, fontWeight: '600' },
  stop: { backgroundColor: t.text },
  stopMark: { color: t.bgPanel, fontSize: 20 },
})
