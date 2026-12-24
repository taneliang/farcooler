/// What a thread is drawn from in the app: the orchestrator pane's
/// (NativeOrchestrator.tsx, ov-1981) and a ticket's page (ticket-kit.tsx,
/// ov-2072): an agent's Markdown, a question's card, the status glyph, the
/// message box, and how a list keeps its place as the window turns.

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import type { Entity, NeedAnswer, Press } from '@farcooler/glacier-core/protocol/messages'
import type { Compose } from '@farcooler/glacier-core/select/compose'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { needOf, primaryQuestion, refusalOf, sent, type ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { offsetOf, placeAt, type Place } from '../pane'
import { blocks, type Span } from '../prose'
import { Icon } from '../icons/Icon'
import type { Theme } from '../shared/theme'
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
          placeholder={label} placeholderTextColor={theme.textFaint} accessibilityLabel={label} editable={props.editable} multiline submitBehavior="newline" enterKeyHint="send" />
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
export function useKeptPlace(lines: readonly string[]) {
  const ref = useRef<FlatList<string>>(null)
  const heights = useRef(new Map<string, number>()).current
  const now = useRef({ lines, offset: 0, height: 0, width: 0, hidden: false, place: null as Place | null, holding: null as ReturnType<typeof setTimeout> | null })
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
  const onScroll = useCallback(({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const at = now.current
    // A size not heard of yet is a turn under way: this scroll is the list's own, not the person's.
    if (at.holding || at.hidden || !e.layoutMeasurement.width || Math.abs(e.layoutMeasurement.width - at.width) > 1) return
    at.offset = e.contentOffset.y
    at.place = at.offset > 2 ? placeAt(at.lines, heights, at.offset + at.height - PAD) : null
  }, [heights])
  const onLayout = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    const at = now.current
    // Hidden behind a phone's page: the list may lose its scroll, so the place is put back when it shows again.
    if (!layout.width || !layout.height) { at.hidden = true; return }
    const turned = at.hidden || (at.width !== 0 && (layout.width !== at.width || layout.height !== at.height))
    Object.assign(at, { width: layout.width, height: layout.height, hidden: false })
    if (!turned || !at.place) return
    release()
    at.holding = setTimeout(() => { at.holding = null }, SETTLE_MS)
    settle()
  }, [release, settle])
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
                : <Text style={[styles.buttonText, filled && styles.primaryText, option.destructive && styles.dangerText]}>{option.title}</Text>}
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
    <View style={[glyphStyle.ring, { borderColor: color, backgroundColor: glyph === 'run' || glyph === 'todo' ? 'transparent' : color }]}>
      {glyph === 'run' && progress !== undefined && <View style={[glyphStyle.fill, { backgroundColor: color, height: `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%` }]} />}
    </View>
  )
}

const glyphStyle = StyleSheet.create({
  ring: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, overflow: 'hidden', justifyContent: 'flex-end', marginTop: 4 },
  fill: { width: '100%' },
})

export type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
export const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const mono = Platform.select({ ios: 'Menlo', default: 'monospace' })
const make = (t: Theme) => StyleSheet.create({
  pane: { flex: 1, backgroundColor: t.bgPanel },
  local: { color: t.text, fontSize: 13, paddingHorizontal: 16, paddingVertical: 8, backgroundColor: t.bgCard },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  row: { paddingHorizontal: 16, paddingVertical: 6, gap: 4 },
  text: { color: t.text, fontSize: 15, lineHeight: 21 },
  muted: { color: t.textMuted, fontSize: 13 },
  notice: { color: t.textMuted, fontSize: 14, fontStyle: 'italic' },
  note: { color: t.textFaint, fontSize: 12, alignSelf: 'flex-end' },
  time: { color: t.textFaint, fontSize: 13, fontVariant: ['tabular-nums'] },
  // Level with a line of `text` beside it.
  beside: { lineHeight: 21 },
  turnRow: { paddingHorizontal: 16, paddingVertical: 6, alignItems: 'flex-end', gap: 2 },
  turn: { backgroundColor: t.bgCard, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8, maxWidth: '88%' },
  turnText: { color: t.text, fontSize: 15, lineHeight: 21 },
  prose: { gap: 8 },
  item: { flexDirection: 'row', gap: 8, paddingLeft: 4 },
  quote: { color: t.textMuted, borderLeftWidth: 3, borderLeftColor: t.borderStrong, paddingLeft: 10 },
  code: { fontFamily: mono, fontSize: 13, backgroundColor: t.bgCard },
  strong: { fontWeight: '600' },
  em: { fontStyle: 'italic' },
  link: { color: t.accentText, textDecorationLine: 'underline' },
  pre: { fontFamily: mono, fontSize: 12, lineHeight: 17, color: t.text, backgroundColor: t.bgCard, borderRadius: 8, padding: 10 },
  add: { color: t.okText },
  del: { color: t.dangerText },
  file: { color: t.textMuted, fontSize: 13 },
  tool: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 28 },
  toolMark: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  toolText: { flex: 1, color: t.textMuted, fontSize: 14 },
  detail: { gap: 6, paddingLeft: 18, paddingTop: 4 },
  detailName: { color: t.textMuted, fontSize: 12, fontWeight: '600' },
  live: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingHorizontal: 16, paddingVertical: 8, minHeight: 44 },
  pressed: { backgroundColor: t.bgSelected },
  card: { marginHorizontal: 12, marginVertical: 6, padding: 14, gap: 8, borderRadius: 12, backgroundColor: t.bgCard },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingTop: 4 },
  button: { minHeight: 44, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  buttonPressed: { opacity: 0.7 },
  primary: { backgroundColor: t.accent },
  secondary: { backgroundColor: t.bgPanel, borderWidth: StyleSheet.hairlineWidth, borderColor: t.borderStrong },
  ghost: { backgroundColor: 'transparent' },
  buttonText: { color: t.text, fontSize: 15, fontWeight: '500' },
  primaryText: { color: t.onAccent },
  dangerText: { color: t.dangerText, fontSize: 14 },
  off: { opacity: 0.45 },
  first: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  firstText: { color: t.text, fontSize: 16, lineHeight: 23 },
  ask: { borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: t.bgCard },
  askText: { color: t.text, fontSize: 15 },
  seat: { padding: 16, gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  doing: { color: t.textFaint, fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  notSent: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 6 },
  notSentText: { flex: 1, color: t.dangerText, fontSize: 14 },
  composing: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  box: { flex: 1, minHeight: 44, maxHeight: 160, borderRadius: 12, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontSize: 16, color: t.text, backgroundColor: t.bgCard },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: t.accent },
  sendMark: { color: t.onAccent, fontSize: 18, fontWeight: '600' },
  stop: { backgroundColor: t.text },
  stopMark: { color: t.bgPanel, fontSize: 20 },
})
