/// The orchestrator pane in React Native primitives (ov-1981, ov-1945's plan
/// item 14): the port of services/web/src/client/glacier/screens/
/// Orchestrator.tsx and Thread.tsx. It reads the same store through the same
/// selectors (select/thread.ts, select/agents.ts) and writes through the same
/// actions (`say`, `stop`, `answer`); only the drawing is new. The words are
/// the core's (`glacierWords`' `thread`).
///
/// - The thread is one bottom-anchored list (an inverted FlatList), its older
///   rows paged in from the runner as it scrolls up. Its lines are the
///   selector's: the orchestrator's rows with the landings among them, a live
///   line per started agent, then each open question as the one filled card.
///   Each line selects its own entity, so a row growing redraws that row.
/// - A tool call with something behind it opens to what it was called with,
///   changed and answered, as on the web; which are open is the store's.
/// - The composer is a native box. What is typed is the store's, by
///   workspace, so leaving the pane (a phone's screen) loses none of it, and
///   a refused send keeps it, with Retry. Send is Stop while the orchestrator
///   works and the box is empty.
/// - First run: what it does, and three asks. With nothing running in the
///   orchestrator's place (ov-1896): why, and Restart or Start.
///
/// - Turned, or moved between docked and full screen, the list keeps the line
///   at the top of the view there (ov-2025), though every row wraps anew.
///
/// What it leaves to later tickets: attaching files (the bridge refuses a
/// message with files: ov-1964), a file's picture (named, with its size), and
/// the web's keys (J / K, ⌘J), which come with a hardware keyboard on iPad.

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { agentOf, glyphOf, launchOf, seatOf } from '@farcooler/glacier-core/select/agents'
import { rowOf } from '@farcooler/glacier-core/select/board'
import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { draftOf, landingOf, needOf, orchestratorTerminal, primaryQuestion, refusalOf, sameThread, sent, threadView } from '@farcooler/glacier-core/select/thread'
import type { ThreadWords } from '@farcooler/web-client/glacier/components/composer/words'
import { localLine, offsetOf, paneSays, placeAt, type Place } from '../pane'
import { blocks, type Span } from '../prose'
import { useTheme, type Theme } from '../shared/theme'

export interface NativeOrchestratorProps {
  words: ThreadWords
  /// The workspace on show: whose orchestrator this is.
  workspace: string
  /// The question is open on the page beside the pane (Needs you): its card shrinks to one line here.
  openOnNeeds(need: Entity<'need'>): boolean
  onOpenNeeds(need: Entity<'need'>): void
  onOpenTicket(key: string): void
  age(ms: number): string
  /// Why an answer wasn't taken, as a sentence.
  notTaken: string
  /// The launch address this is connected through (ov-2045), null on any other runner.
  local: string | null
  /// Each send's outcome, for the local test setup's log (the device walk waits on it).
  log?(what: string, detail: Record<string, unknown>): void
}

export function NativeOrchestrator(props: NativeOrchestratorProps): ReactNode {
  const { words, workspace } = props
  const theme = useTheme()
  const styles = stylesFor(theme)
  const { actions, store, sync } = useGlacier()
  // The Agents list says which terminal is the orchestrator; the thread is that terminal's rows.
  useTopic(useMemo(() => ({ kind: 'agents', workspace }) as const, [workspace]))
  const terminal = useSelector(useCallback(state => orchestratorTerminal(state, workspace), [workspace]))
  const topic = useMemo(() => terminal ? { kind: 'thread', terminal } as const : null, [terminal])
  useTopic(topic)
  const select = useMemo(() => threadView(terminal, workspace), [terminal, workspace])
  const view = useSelector(select, sameThread)
  const opening = useSelector(state => state.topics[terminal === null ? `agents:${workspace}` : `thread:${terminal}`]?.status !== 'live')
  const seat = useSelector(useMemo(() => seatOf(workspace), [workspace]))
  const draft = useSelector(useMemo(() => draftOf(workspace), [workspace]))
  const says = paneSays(view, draft, seat, terminal, opening, words)
  const box = useRef<ComponentRef<typeof TextInput>>(null)

  const send = useCallback(async (text: string): Promise<void> => {
    const held = draftOf(workspace)(store.read())
    if (!terminal || seat || held.sending || !text.trim()) return
    actions.draft(workspace, { sending: true, notSent: false, notAttached: null })
    // The words go as typed (ov-1739): nothing trimmed or rewrapped.
    const why = await actions.say(terminal, text, [])
    props.log?.('runner: sent', { ok: why === null, why })
    const now = draftOf(workspace)(store.read()).text
    if (why !== null) return actions.draft(workspace, { sending: false, notSent: true, why, ...(now ? {} : { text }) })
    // Words typed while it was going wait for the next message.
    actions.draft(workspace, { sending: false, ...(now === text ? { text: '', pasted: [] } : {}) })
  }, [actions, store, workspace, terminal, seat, props.log])
  const submit = useCallback(() => void send(draftOf(workspace)(store.read()).text), [send, store, workspace])
  const stop = async (): Promise<void> => {
    if (!terminal) return
    const { turn } = view
    actions.draft(workspace, { notStopped: null })
    const word = await actions.stop(terminal)
    if (word !== null) actions.draft(workspace, { notStopped: { word, turn } })
  }
  const ask = (text: string): void => {
    if (says.live) void send(text)
    else {
      actions.draft(workspace, { text, pasted: [], notSent: false })
      box.current?.focus()
    }
  }
  const notStopped = !seat && view.working && draft.notStopped?.turn === view.turn && draft.notStopped
    ? words.refused[draft.notStopped.word] ?? words.notSent : null

  const list = `thread:${terminal ?? ''}`
  const onToggle = useCallback((id: string) => {
    actions.activate(list, id)
    actions.open(id, !store.read().ui.opened[id])
  }, [actions, store, list])
  const shared: Shared = useMemo(() => ({
    words, workspace, styles, theme, onToggle, openOnNeeds: props.openOnNeeds, onOpenNeeds: props.onOpenNeeds,
    onOpenTicket: props.onOpenTicket, onReply: () => box.current?.focus(), age: props.age, notTaken: props.notTaken,
  }), [words, workspace, styles, theme, onToggle, props.openOnNeeds, props.onOpenNeeds, props.onOpenTicket, props.age, props.notTaken])
  // Newest first, for the inverted list: it stays at the bottom as lines arrive.
  const newestFirst = useMemo(() => [...view.lines].reverse(), [view.lines])
  const kept = useKeptPlace(newestFirst)
  const { measured } = kept
  const renderItem = useCallback(({ item }: { item: string }) => <View onLayout={e => measured(item, e)}><Line line={item} shared={shared} /></View>, [shared, measured])
  const older = useCallback(() => { if (topic) void sync.older(topic) }, [sync, topic])

  return (
    <KeyboardAvoidingView style={styles.pane} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={0}>
      {props.local !== null && <Text testID="pane-local" style={styles.local}>{localLine(props.local)}</Text>}
      {says.firstRun ? (
        <View style={styles.first}>
          <Text style={styles.firstText}>{words.firstRun.intro}</Text>
          <Text style={styles.firstText}>{words.firstRun.prompt}</Text>
          {words.firstRun.asks.map(text => (
            <Pressable key={text} onPress={() => ask(text)} accessibilityRole="button" style={({ pressed }) => [styles.ask, pressed && styles.pressed]}>
              <Text style={styles.askText}>{text}</Text>
            </Pressable>
          ))}
          {!terminal && !seat && <Text style={styles.muted}>{words.noOrchestrator}</Text>}
        </View>
      ) : opening && !view.lines.length ? (
        <View style={styles.center}><ActivityIndicator /></View>
      ) : (
        <FlatList
          {...kept.list}
          inverted
          data={newestFirst}
          keyExtractor={line => line}
          renderItem={renderItem}
          accessibilityLabel={words.thread}
          onEndReached={older}
          onEndReachedThreshold={0.5}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={threadPad}
        />
      )}
      {seat && !opening && <Seat seat={seat} workspace={workspace} styles={styles} />}
      {says.doing && <Text style={styles.doing} accessibilityLiveRegion="polite">{says.doing}…</Text>}
      {says.notSent && (
        <View style={styles.notSent} accessibilityRole="alert">
          <Text style={styles.notSentText}>{says.notSent}</Text>
          {draft.notSent && <Pressable onPress={submit} accessibilityRole="button" style={[styles.button, styles.ghost]}><Text style={styles.buttonText}>{words.retry}</Text></Pressable>}
        </View>
      )}
      {notStopped && <Text style={[styles.notSent, styles.notSentText]} accessibilityRole="alert">{notStopped}</Text>}
      <View style={styles.composer}>
        <TextInput
          ref={box}
          testID="pane-box"
          style={styles.box}
          value={draft.text}
          onChangeText={text => actions.draft(workspace, { text, pasted: [], notSent: false })}
          placeholder={words.composer}
          placeholderTextColor={theme.textFaint}
          accessibilityLabel={words.composer}
          editable={says.live || !terminal}
          multiline
          submitBehavior="newline"
          enterKeyHint="send"
        />
        {says.stopping ? (
          <Pressable onPress={() => void stop()} accessibilityRole="button" accessibilityLabel={words.stop} style={[styles.send, styles.stop]}>
            <View style={styles.stopMark} />
          </Pressable>
        ) : (
          <Pressable onPress={submit} accessibilityRole="button" accessibilityLabel={words.send} testID="pane-send"
            disabled={!says.live || !draft.text.trim() || draft.sending} style={[styles.send, (!says.live || !draft.text.trim()) && styles.off]}>
            {draft.sending ? <ActivityIndicator color={theme.onAccent} /> : <Text style={styles.sendMark}>↑</Text>}
          </Pressable>
        )}
      </View>
    </KeyboardAvoidingView>
  )
}

/// How long after a turn the rows go on wrapping to the new width.
const SETTLE_MS = 600
const PAD = 12

/// The list's place in the thread, held while the rows wrap to a new width: the line at the top of the view stays there.
/// At the newest line there is nothing to hold, since the list is inverted.
function useKeptPlace(lines: readonly string[]) {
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

interface Shared {
  words: ThreadWords
  workspace: string
  styles: Styles
  theme: Theme
  onToggle(row: string): void
  openOnNeeds(need: Entity<'need'>): boolean
  onOpenNeeds(need: Entity<'need'>): void
  onOpenTicket(key: string): void
  onReply(): void
  age(ms: number): string
  notTaken: string
}

const Line = memo(function Line({ line, shared }: { line: string; shared: Shared }): ReactNode {
  const colon = line.indexOf(':')
  const prefix = colon > 0 ? line.slice(0, colon) : ''
  const id = line.slice(colon + 1)
  if (prefix === 'agent') return <AgentLine id={id} shared={shared} />
  if (prefix === 'need') return <Question id={id} shared={shared} />
  if (prefix === 'landing') return <LandingLine id={id} shared={shared} />
  return <Row id={line} shared={shared} />
})

function Row({ id, shared }: { id: string; shared: Shared }): ReactNode {
  const row = useSelector(useMemo(() => rowOf(id), [id]))
  const open = useSelector(useCallback(state => state.ui.opened[id] === true, [id]))
  const { styles, theme } = shared
  if (!row) return null
  if (row.kind === 'turn') {
    return (
      <View style={styles.turnRow}>
        <View style={styles.turn}><Text style={styles.turnText} selectable>{row.text}</Text></View>
        {row.note && <Text style={styles.note}>{row.note}</Text>}
      </View>
    )
  }
  if (row.kind === 'tool') {
    const mark = row.state === 'fail' ? theme.danger : row.state === 'run' ? theme.accent : theme.textFaint
    const line = (
      <View style={styles.tool}>
        <View style={[styles.toolMark, { backgroundColor: row.state === 'run' ? 'transparent' : mark, borderColor: mark }]} />
        <Text style={styles.toolText} numberOfLines={open ? undefined : 1}>{row.text}</Text>
        {row.detail && <Text style={styles.chevron}>{open ? '▴' : '▾'}</Text>}
      </View>
    )
    if (!row.detail) return <View style={styles.row}>{line}</View>
    const { detail } = row
    return (
      <View style={styles.row}>
        <Pressable onPress={() => shared.onToggle(id)} hitSlop={8} accessibilityRole="button" accessibilityState={{ expanded: open }}>{line}</Pressable>
        {open && (
          <View style={styles.detail}>
            <Text style={styles.detailName}>{detail.name}</Text>
            {detail.input && <Text style={styles.pre} selectable>{detail.input}</Text>}
            {detail.diff?.map((lines, at) => (
              <Text key={at} style={styles.pre} selectable>{lines.map((text, i) => (
                <Text key={i} style={text.startsWith('+') ? styles.add : text.startsWith('-') ? styles.del : undefined}>{text}{'\n'}</Text>
              ))}</Text>
            ))}
            {detail.result && <Text style={styles.pre} selectable>{detail.result}</Text>}
          </View>
        )}
      </View>
    )
  }
  return (
    <View style={styles.row}>
      {row.kind === 'prose' ? <Prose text={row.text} styles={styles} /> : row.text ? <Text style={row.kind === 'notice' ? styles.notice : styles.text} selectable>{row.text}</Text> : null}
      {row.files?.map(file => <Text key={`${file.from}:${file.index}`} style={styles.file}>{file.name}{file.size ? ` · ${file.size}` : ''}</Text>)}
      {row.note && <Text style={styles.note}>{row.note}</Text>}
    </View>
  )
}

function Prose({ text, styles }: { text: string; styles: Styles }): ReactNode {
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

/// One live line per started agent: its glyph fills and its words change in place.
function AgentLine({ id, shared }: { id: string; shared: Shared }): ReactNode {
  const agent = useSelector(useMemo(() => agentOf(id), [id]))
  // An ask answered a moment ago leaves the line saying what comes after (ov-1755).
  const glyph = useSelector(useMemo(() => glyphOf(id), [id]))
  if (!agent?.line || !glyph) return null
  const line = glyph === agent.glyph ? agent.line : agent.calmLine ?? agent.line
  const { styles } = shared
  return (
    <Pressable onPress={() => agent.ticket && shared.onOpenTicket(agent.ticket)} accessibilityRole="button"
      style={({ pressed }) => [styles.live, pressed && styles.pressed]}>
      <Glyph glyph={glyph} progress={agent.progress} theme={shared.theme} />
      <View style={styles.flex}>
        <Text style={styles.text} numberOfLines={2}>{line}</Text>
        <Text style={styles.muted} numberOfLines={1}>{agent.label}</Text>
      </View>
    </Pressable>
  )
}

/// A landing or a failed gate, with its counts; it opens the landing's ticket.
function LandingLine({ id, shared }: { id: string; shared: Shared }): ReactNode {
  const landing = useSelector(useMemo(() => landingOf(id), [id]))
  if (!landing) return null
  const { styles } = shared
  return (
    <Pressable onPress={() => landing.ticket && shared.onOpenTicket(landing.ticket)} accessibilityRole="button" accessibilityHint={shared.words.openLanding}
      style={({ pressed }) => [styles.live, pressed && styles.pressed]}>
      <Glyph glyph={landing.failed ? 'fail' : 'done'} theme={shared.theme} />
      <View style={styles.flex}>
        <Text style={styles.text} numberOfLines={2}>{landing.text}</Text>
        {landing.detail && <Text style={styles.muted} numberOfLines={1}>{landing.detail}</Text>}
      </View>
      <Text style={styles.time}>{landing.time}</Text>
    </Pressable>
  )
}

/// A question: the thread's one filled card, with its answers. The newest
/// card's marked answer is filled (the window's one primary); while Needs you
/// beside the pane has it open it shrinks to one line, so the window draws it
/// once. An answer drops it from the store, which clears both places; a
/// refused one is back, saying so.
function Question({ id, shared }: { id: string; shared: Shared }): ReactNode {
  const { actions } = useGlacier()
  const need = useSelector(useMemo(() => needOf(id), [id]))
  const primary = useSelector(useMemo(() => primaryQuestion(shared.openOnNeeds, shared.workspace), [shared.openOnNeeds, shared.workspace])) === id
  const refusal = useSelector(useMemo(() => refusalOf(id), [id]))
  const [answering, setAnswering] = useState<string | null>(null)
  useEffect(() => { if (refusal) setAnswering(null) }, [refusal])
  const { styles } = shared
  if (!need) return null
  const answers = sent(need)
  if (!answers.length) return null
  if (shared.openOnNeeds(need)) {
    return (
      <Pressable onPress={() => shared.onOpenNeeds(need)} accessibilityRole="button" style={({ pressed }) => [styles.live, pressed && styles.pressed]}>
        <Glyph glyph="ask" theme={shared.theme} />
        <Text style={[styles.text, styles.flex]} numberOfLines={1}>{need.who}: {need.text}</Text>
        <Text style={[styles.time, styles.beside]}>{shared.words.openOnNeeds}</Text>
      </Pressable>
    )
  }
  const answer = async (option: (typeof answers)[number]): Promise<void> => {
    setAnswering(option.id)
    // On success the card goes with the item; on a refusal it is back, and its buttons with it.
    if (!(await actions.answer(need.id, option.press))) setAnswering(null)
  }
  return (
    <View style={styles.card} accessibilityLabel={need.who ?? `${need.about} ${need.key}`}>
      <View style={styles.cardHead}>
        <Glyph glyph="ask" theme={shared.theme} />
        <Text style={[styles.muted, styles.flex]} numberOfLines={1}>{need.who ?? `${need.about} ${need.key}`}</Text>
        <Text style={styles.time}>{shared.age(need.since)}</Text>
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
        <Pressable onPress={shared.onReply} accessibilityRole="button" style={[styles.button, styles.ghost]}>
          <Text style={styles.buttonText}>{shared.words.reply}</Text>
        </Pressable>
      </View>
      {refusal && <Text style={styles.dangerText} accessibilityRole="alert">{shared.notTaken}</Text>}
    </View>
  )
}

/// The orchestrator's empty place (ov-1896): why, and Restart or Start as the core offers them.
function Seat({ seat, workspace, styles }: { seat: Entity<'seat'>; workspace: string; styles: Styles }): ReactNode {
  const { actions } = useGlacier()
  const { restart, start } = seat
  const restarting = useSelector(useMemo(() => launchOf(restart?.terminal ?? ''), [restart?.terminal]))
  const starting = useSelector(useMemo(() => launchOf(workspace), [workspace]))
  const busy = !!restarting?.sending || !!starting?.sending
  const why = restart?.refused ?? start?.refused ?? restarting?.failed ?? starting?.failed
  return (
    <View style={styles.seat}>
      <Text style={styles.text} accessibilityLiveRegion="polite">{seat.line}</Text>
      <View style={styles.answers}>
        {restart && (
          <Pressable onPress={() => void actions.restart(restart.terminal)} disabled={!!restart.refused || busy} accessibilityRole="button"
            accessibilityLabel={restart.name} style={[styles.button, styles.secondary, (!!restart.refused || busy) && styles.off]}>
            <Text style={styles.buttonText}>{restart.label}</Text>
          </Pressable>
        )}
        {start && start.agents[0] && (
          <Pressable onPress={() => void actions.startOrchestrator(workspace, start.agents[0].id)} disabled={!!start.refused || busy} accessibilityRole="button"
            style={[styles.button, restart ? styles.ghost : styles.secondary, (!!start.refused || busy) && styles.off]}>
            <Text style={styles.buttonText}>{start.label} · {start.agents[0].label}</Text>
          </Pressable>
        )}
      </View>
      {why && <Text style={styles.muted}>{why}</Text>}
    </View>
  )
}

/// The core's status glyph: a ring that fills as the agent goes on, a dot when it asks, is done or failed.
function Glyph({ glyph, progress, theme }: { glyph: Entity<'agent'>['glyph']; progress?: number; theme: Theme }): ReactNode {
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

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

const threadPad = { paddingVertical: PAD }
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
  chevron: { color: t.textFaint, fontSize: 12 },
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
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border },
  box: { flex: 1, minHeight: 44, maxHeight: 160, borderRadius: 12, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontSize: 16, color: t.text, backgroundColor: t.bgCard },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: t.accent },
  sendMark: { color: t.onAccent, fontSize: 20, fontWeight: '700' },
  stop: { backgroundColor: t.text },
  stopMark: { width: 12, height: 12, borderRadius: 2, backgroundColor: t.bgPanel },
})
