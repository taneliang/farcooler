/// What a thread is drawn from in the app: the orchestrator pane's
/// (NativeOrchestrator.tsx, ov-1981) and a ticket's page (ticket-kit.tsx,
/// ov-2072): an agent's Markdown, a question's card, the status glyph, and the
/// message box and its Send. Their list is kept-list.tsx's.

import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { Pressable, StyleSheet, View, type TextInput } from 'react-native'

import type { Entity, NeedAnswer, Press, RowFile } from '@farcooler/glacier-core/protocol/messages'
import type { Compose } from '@farcooler/glacier-core/select/compose'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { needOf, primaryQuestion, quietLine, refusalOf, sent, type ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { blocks, placed } from '../prose'
import { Icon } from '../icons/Icon'
import { lastAlone, useAnswerSize } from '../shared/Action'
import { coded } from '../shared/coded'
import { DOT_IN, lineUnder, partOf } from '../shared/group'
import { useLarge } from '../shared/large'
import { FilesIn } from '../mac/hands'
import { Selectable } from '../shared/selectable'
import { Text } from '../shared/text'
import { space, useTheme, type Theme } from '../shared/theme'
import { MAYBE_SENT } from '../shared/words'
import { AttachButton, Waiting } from './attaching'
import { HELD_QUESTION_UPDATING } from '../account/words'
import { useHeld } from './Connection'
import { DELIVERED, saysDropped } from '../drafts/words'
import { KitButton } from './kit-button'
import { Long } from './long'
import { MessageField } from './message-field'
import { LINE_MARK, LineGlyph } from './needs-kit'
import { State } from './outgoing'
import { Picture } from './pictures'
import { Blocks } from './reply'
import { useTake } from './taken'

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

/// The message box and what waits beside it. `instead` is drawn in Send's place (Stop, while the orchestrator works).
/// `files`, its words, says files can wait beside the message (ov-2112), and `attach` that more can be added.
export function MessageBox(props: {
  compose: Compose<ComponentRef<typeof TextInput>>; label: string; sendLabel: string; disabled?: boolean; editable?: boolean; instead?: ReactNode; onBlur?(): void
  files?: ThreadWords; attach?: boolean; testID: string; styles: Styles
}): ReactNode {
  const { compose: { draftKey, draft, box, submit }, styles, label, files: words, testID } = props
  const { actions } = useGlacier()
  const waiting = draft.files ?? [], takes = !!words && !!props.attach, take = useTake(draftKey)
  return (
    <View>
      <KeptNote unsure={!!draft.unsure} dropped={draft.dropped} onDismiss={() => actions.draft(draftKey, { unsure: false, dropped: undefined })} styles={styles} />
      {words && <Waiting draftKey={draftKey} files={waiting} words={words} />}
      <FilesIn draftKey={draftKey} on={takes && props.editable !== false} style={styles.composer}>
        <MessageField box={box} testID={testID} value={draft.text} onChange={text => actions.draft(draftKey, { text, pasted: [] })} label={label} sendLabel={props.sendLabel} onSend={submit} onBlur={props.onBlur}
          ready={!!draft.text.trim() || !!waiting.length} disabled={props.disabled} editable={props.editable} instead={props.instead} onFiles={takes ? take : undefined}
          before={words && props.attach && <AttachButton draftKey={draftKey} words={words} disabled={props.editable === false} testID={`${testID}-attach`} />} />
      </FilesIn>
    </View>
  )
}

/// What a restored message has to say for itself (ov-2209, drafts/keep.ts).
function KeptNote({ unsure, dropped, onDismiss, styles }: { unsure: boolean; dropped?: readonly string[]; onDismiss(): void; styles: Styles }): ReactNode {
  if (!unsure && !dropped?.length) return null
  return (
    <View style={styles.kept} testID="draft-kept" accessibilityRole="alert">
      {unsure && <Text style={styles.muted}>{MAYBE_SENT}</Text>}
      {!!dropped?.length && <Text style={styles.muted}>{saysDropped(dropped, unsure)}</Text>}
      {/* Files that went, or aren't wanted now, would otherwise be named until the next send. */}
      <KitButton variant="ghost" label="Dismiss" onPress={onDismiss} />
    </View>
  )
}

/// Why a file or Stop didn't go, over the box.
export function NotSent({ said, styles }: { said: string; styles: Styles }): ReactNode {
  return <View style={styles.notSent} accessibilityRole="alert"><Text style={styles.notSentText}>{said}</Text></View>
}

/// A person's message: a bubble at their side, in the accent, as each system's own messages are.
/// `delivered` is said of the last one sent from here.
export function Turn({ row, delivered, ...files }: { row: Entity<'row'>; delivered?: boolean } & Sending): ReactNode {
  const { styles } = files
  return (
    <View style={styles.turnRow}>
      {!!row.text && <View style={styles.turn}><Selectable style={styles.turnText}>{row.text}</Selectable></View>}
      <Files files={row.files} {...files} />
      {row.note ? <Text style={styles.note}>{row.note}</Text> : delivered && <State said={DELIVERED} />}
    </View>
  )
}

/// Whose files a row's are: its thread's, by the terminal. Without it, or the words for one, a picture is a line as any file is.
interface Sending { terminal: string | null; words?: ThreadWords; styles: Styles }

/// The files a row has: a picture is drawn (ov-2205), and any other is its name and size.
function Files({ files, terminal, words, styles }: { files?: readonly RowFile[] } & Sending): ReactNode {
  return files?.map(file => file.image && terminal && words ? (
    <Picture key={`${file.from}:${file.row}:${file.index}`} terminal={terminal} file={file} words={words.files} />
  ) : (
    <View key={`${file.from}:${file.row}:${file.index}`} style={styles.file}>
      <Icon of="paperclip" like={styles.fileText} />
      <Text style={[styles.fileText, styles.shrinks]}>{file.name}{file.size ? ` · ${file.size}` : ''}</Text>
    </View>
  ))
}

/// What a row says and the files it draws, here and in a ticket's Activity: a reply is Markdown, with the pictures it sent
/// where it names them, and anything else is as written.
export function RowBody({ row, ...files }: { row: Entity<'row'> } & Sending): ReactNode {
  const { styles } = files
  if (row.kind === 'prose') return <Prose text={row.text} files={row.files} {...files} />
  return (
    <>
      {!!row.text && <Selectable style={row.kind === 'notice' ? styles.notice : styles.text}>{row.text}</Selectable>}
      <Files files={row.files} {...files} />
    </>
  )
}

/// Turns nobody typed, one or several in a row (ov-2229): one quiet line that opens to what each says, under its own name
/// and time when there are several.
export function QuietLine({ rows, open, onToggle, theme, ...files }: { rows: readonly Entity<'row'>[]; open: boolean; onToggle(): void; theme: Theme } & Sending): ReactNode {
  const { styles, words } = files
  return (
    <>
      <Pressable onPress={onToggle} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.tool}>
        <Text style={[styles.quiet, styles.shrinks]}>{quietLine(rows, words?.quiet)}</Text>
        <Icon of="chevron-down" over={open} like={styles.quiet} color={theme.textFaint} />
      </Pressable>
      {open && rows.map(row => (
        <View key={row.id} style={styles.quietRow}>
          {rows.length > 1 && <Text style={styles.detailName}>{quietLine([row], words?.quiet)}</Text>}
          <RowBody row={row} {...files} />
        </View>
      ))}
    </>
  )
}

/// A line that opens something, as a row of the lists' cards (group.ts): an agent at work, a landing, or a question open
/// beside the thread. `first` and `last` are where it is in its card.
export function LineRow({ first, last, hint, onPress, styles, theme, children }: { first: boolean; last: boolean; hint?: string; onPress(): void; styles: Styles; theme: Theme; children: ReactNode }): ReactNode {
  const under = lineUnder(theme, last, LINE_MARK)
  return (
    <View style={[first && styles.above, last && styles.below]}>
      <View style={partOf(theme, first, last)}>
        <Pressable onPress={onPress} accessibilityRole="button" accessibilityHint={hint} android_ripple={theme.ripple ? { color: theme.ripple } : undefined}
          style={({ pressed }) => [styles.live, pressed && !theme.ripple && styles.pressed]}>{children}</Pressable>
        {under && <View style={under} />}
      </View>
    </View>
  )
}

/// A line's words, which are cut after `lines` of them, what is said under them, and what is at its end. In large text
/// none of it is cut, and the end goes under the words.
export function LineWords({ words, lines, sub, end, styles }: { words: ReactNode; lines: number; sub?: string; end?: string; styles: Styles }): ReactNode {
  const large = useLarge()
  const ends = !!end && <Text style={[styles.time, styles.beside]}>{end}</Text>
  return (
    <>
      <View style={styles.flex}>
        <Text style={styles.text} numberOfLines={large ? undefined : lines}>{words}</Text>
        {!!sub && <Text style={styles.muted} numberOfLines={large ? undefined : 1}>{sub}</Text>}
        {large && ends}
      </View>
      {!large && ends}
    </>
  )
}

function Prose({ text, files, ...sending }: { text: string; files?: readonly RowFile[] } & Sending): ReactNode {
  const { styles } = sending
  const theme = useTheme()
  const { parts, left } = useMemo(() => placed(blocks(text), files), [text, files])
  return (
    <View style={styles.prose}>
      <Blocks parts={parts} styles={styles} theme={theme} picture={(part, i) => sending.terminal && sending.words
        // By its file too: a reply that is still being written may have another here next.
        ? <Picture key={`${i}:${part.file.from}:${part.file.row}:${part.file.index}`} terminal={sending.terminal} file={part.file} words={sending.words.files} alt={part.alt} /> : <Files key={i} files={[part.file]} {...sending} />} />
      <Files files={left} {...sending} />
    </View>
  )
}

/// Words a ticket has of its own, which are Markdown too (ov-2268).
export function Words({ text, quiet }: { text: string; quiet?: boolean }): ReactNode {
  const theme = useTheme()
  const styles = stylesFor(theme)
  const parts = useMemo(() => blocks(text), [text])
  return <View style={styles.prose}><Blocks parts={parts} styles={styles} theme={theme} quiet={quiet} /></View>
}

/// A question: the thread's one filled card, with its answers. The newest
/// card's marked answer is filled (the window's one primary); while Needs you
/// beside the pane has it open it shrinks to one line, so the window draws it
/// once. An answer drops it from the store, which clears both places; a
/// refused one is back, saying so.
/// Shrunk, `first` and `last` are where it is among others like it.
export function Question({ id, first = true, last = true, shared }: { id: string; first?: boolean; last?: boolean; shared: Asking }): ReactNode {
  const { actions } = useGlacier()
  const need = useSelector(useMemo(() => needOf(id), [id]))
  const primary = useSelector(useMemo(() => primaryQuestion(shared.openOnNeeds, shared.workspace), [shared.openOnNeeds, shared.workspace])) === id && !shared.pagePrimary
  const refusal = useSelector(useMemo(() => refusalOf(id), [id]))
  const [answering, setAnswering] = useState<string | null>(null)
  useEffect(() => { if (refusal) setAnswering(null) }, [refusal])
  const { styles, onPlace, onPrimary } = shared
  // Off on an old list, saying why, and the room for that stays (ov-2207).
  const held = useHeld(HELD_QUESTION_UPDATING)
  const why = useRef<string | null>(null)
  if (held) why.current = held
  const large = useLarge()
  const holds = primary && !!need && !shared.openOnNeeds(need)
  useEffect(() => {
    if (!holds) return
    onPrimary?.(true)
    return () => onPrimary?.(false)
  }, [holds, onPrimary])
  // On its ticket's page an answer that sends nothing opens a tab there, and a question with nothing to press is still said.
  const answers = !need ? [] : !onPlace ? sent(need) : need.answers.filter(({ press }) => !place(press) || shared.hasPlace?.(press))
  const replies = !!need && (!onPlace || need.reply)
  const size = useAnswerSize([...answers.map(option => option.title), ...(replies ? [shared.words.reply] : [])])
  if (!need || (!answers.length && !onPlace)) return null
  if (shared.openOnNeeds(need)) {
    return (
      <LineRow first={first} last={last} onPress={() => shared.onOpenNeeds(need)} styles={styles} theme={shared.theme}>
        <LineGlyph status="ask" />
        <LineWords words={coded(`${need.who}: ${need.text}`, shared.theme)} lines={1} end={shared.openWhere?.(need) ?? shared.words.openOnNeeds} styles={styles} />
      </LineRow>
    )
  }
  const answer = async (option: NeedAnswer): Promise<void> => {
    const { press } = option
    if (place(press)) return onPlace?.(press)
    if (held) return
    setAnswering(option.id)
    // On success the card goes with the item; on a refusal it is back, and its buttons with it.
    if (!(await actions.answer(need.id, press))) setAnswering(null)
  }
  const said = (
    <View style={styles.askedWords}>
      {need.text.split(/\n\s*\n/).filter(part => part.trim()).map((part, i) => <Text key={i} style={i ? styles.text : styles.asked}>{coded(part, shared.theme)}</Text>)}
      {need.detail && <Text style={styles.askedMore}>{coded(need.detail, shared.theme)}</Text>}
    </View>
  )
  return (
    <View style={[partOf(shared.theme, true, true), styles.card]} accessibilityLabel={need.who ?? `${need.about} ${need.key}`}>
      <View style={styles.cardHead}>
        <LineGlyph status="ask" />
        <Text style={[styles.muted, styles.beside, styles.flex]} numberOfLines={large ? undefined : 1}>{need.who ?? `${need.about} ${need.key}`}</Text>
        <Text style={[styles.time, styles.beside]}>{shared.age(need.since)}</Text>
      </View>
      {onPlace ? <Long id={need.id} from={0}>{said}</Long> : said}
      <View style={[styles.answers, replies && lastAlone(answers.length + 1, size) && styles.endsQuiet]}>
        {answers.map(option => (
          <KitButton key={option.id} variant={primary && option.marked ? 'primary' : 'secondary'} destructive={option.destructive} label={option.title} answer={size}
            disabled={answering !== null || (!!held && !place(option.press))} hint={held && !place(option.press) ? held : undefined}
            busy={answering === option.id} onPress={() => void answer(option)} />
        ))}
        {replies && <KitButton variant="ghost" label={shared.words.reply} answer={size} onPress={() => shared.onReply(need)} />}
      </View>
      {why.current !== null && answers.some(option => !place(option.press)) &&
        <Text testID="need-held" style={[styles.muted, !held && styles.unsaid]} accessibilityElementsHidden={!held} importantForAccessibility={held ? 'auto' : 'no-hide-descendants'}>{why.current}</Text>}
      {refusal && <Text style={styles.dangerText} accessibilityRole="alert">{shared.notTaken(refusal)}</Text>}
    </View>
  )
}

export type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
export const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const make = (t: Theme) => StyleSheet.create({
  pane: { flex: 1, backgroundColor: t.bgPanel },
  local: { ...t.type.meta, color: t.text, paddingHorizontal: t.edge, paddingVertical: space['2'], backgroundColor: t.bgCard },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  shrinks: { flexShrink: 1 },
  row: { paddingHorizontal: t.edge, paddingVertical: space['2'], gap: space['1'] },
  text: { ...t.type.body, color: t.text },
  muted: { ...t.type.meta, color: t.textMuted },
  // In the chat these lie over the conversation (behind.tsx), whose words they would otherwise run into.
  held: { backgroundColor: t.bgPanel, ...t.type.meta, color: t.textMuted, paddingHorizontal: t.edge, paddingBottom: space['2'] },
  unsaid: { opacity: 0 },
  notice: { ...t.type.detail, color: t.textMuted, fontStyle: 'italic' },
  quiet: { ...t.type.meta, color: t.textFaint },
  quietRow: { gap: space['0'], paddingBottom: space['2'] },
  note: { ...t.type.small, color: t.textFaint, alignSelf: 'flex-end' },
  time: { ...t.type.meta, color: t.textFaint, fontVariant: ['tabular-nums'] },
  // Level with a line of `text` beside it.
  beside: { lineHeight: t.type.body.lineHeight },
  turnRow: { paddingHorizontal: t.edge, paddingVertical: space['2'], alignItems: 'flex-end', gap: space['1'] },
  turn: { backgroundColor: t.accent, borderRadius: t.radius.bubble, borderBottomRightRadius: t.message.tail, borderCurve: 'continuous', paddingHorizontal: space['4'], paddingVertical: space['2'], maxWidth: '80%' },
  turnText: { ...t.type.body, color: t.onAccent },
  prose: { gap: space['2'] },
  item: { flexDirection: 'row', gap: space['2'], paddingLeft: space['1'] },
  quoted: { gap: space['2'], borderLeftWidth: 3, borderLeftColor: t.borderStrong, paddingLeft: space['3'] },
  quieter: { color: t.textMuted },
  title: { ...t.type.heading },
  mark: { minWidth: space['4'] },
  box: { minWidth: space['4'], height: t.type.body.lineHeight, justifyContent: 'center' },
  strike: { textDecorationLine: 'line-through' },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: t.borderStrong, marginVertical: space['1'] },
  table: { alignSelf: 'stretch' },
  tableScroll: { paddingBottom: space['2'] },
  tableRow: { flexDirection: 'row', paddingVertical: space['1'], borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.borderStrong },
  tableHead: { fontWeight: '600', color: t.textMuted },
  code: { fontFamily: t.type.mono.fontFamily, fontSize: t.type.mono.fontSize, backgroundColor: t.fill },
  strong: { fontWeight: '600' },
  em: { fontStyle: 'italic' },
  link: { color: t.accentText, textDecorationLine: t.ripple ? 'underline' : 'none' },
  linkHost: { color: t.textMuted },
  pre: { ...t.type.monoSmall, color: t.text, backgroundColor: t.fill, borderRadius: t.radius.code, padding: space['3'] },
  add: { color: t.diffAdd },
  del: { color: t.diffDel },
  file: { flexDirection: 'row', alignItems: 'center', gap: space['2'], maxWidth: '100%', paddingHorizontal: space['3'], paddingVertical: space['2'], borderRadius: t.radius.code, backgroundColor: t.bgCard, alignSelf: 'flex-start' },
  fileText: { ...t.type.detail, color: t.text },
  tool: { flexDirection: 'row', alignItems: 'center', gap: space['3'], minHeight: 28 },
  toolMark: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  toolText: { ...t.type.detail, flex: 1, color: t.textMuted },
  detail: { gap: space['2'], paddingLeft: space['5'], paddingTop: space['1'] },
  detailName: { ...t.type.small, color: t.textMuted, fontWeight: '600' },
  live: { flexDirection: 'row', alignItems: 'flex-start', gap: space['3'], paddingHorizontal: space['4'], paddingVertical: space['3'], minHeight: t.list.row },
  above: { paddingTop: space['2'] },
  below: { paddingBottom: space['2'] },
  pressed: { backgroundColor: t.bgPressed },
  // In a group's card (shared/group.ts).
  card: { marginVertical: space['2'], padding: space['4'], gap: space['2'] },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space['2'], marginLeft: -DOT_IN },
  asked: { ...t.type.heading, color: t.text },
  askedWords: { gap: space['2'] },
  askedMore: { ...t.type.detail, color: t.textMuted },
  // As wide as the card's words, as Needs you's.
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'], paddingTop: space['2'], width: '100%' },
  endsQuiet: { marginBottom: -space['3'] },
  dangerText: { ...t.type.detail, color: t.dangerText },
  first: { flex: 1, justifyContent: 'center', padding: space['6'], gap: space['3'] },
  firstText: { ...t.type.body, color: t.text },
  askPart: { marginHorizontal: 0 },
  seat: { marginHorizontal: t.edge, marginVertical: space['2'], padding: space['4'], gap: space['2'], borderRadius: t.radius.group, backgroundColor: t.bgCard },
  doing: { backgroundColor: t.bgPanel, ...t.type.meta, color: t.textFaint, paddingHorizontal: t.edge, paddingBottom: space['2'] },
  notSent: { backgroundColor: t.bgPanel, flexDirection: 'row', alignItems: 'center', gap: space['2'], paddingHorizontal: t.edge, paddingVertical: space['2'] },
  kept: { backgroundColor: t.bgPanel, gap: space['1'], paddingHorizontal: t.edge, paddingTop: space['2'] },
  notSentText: { ...t.type.detail, flex: 1, color: t.dangerText },
  composer: { paddingHorizontal: t.edge, paddingVertical: space['2'] },
})
