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

import { memo, useCallback, useMemo, useRef, type ComponentRef, type ReactNode } from 'react'
import { ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Pressable, Text, TextInput, View } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { agentOf, glyphOf, launchOf, seatOf } from '@farcooler/glacier-core/select/agents'
import { rowOf } from '@farcooler/glacier-core/select/board'
import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { draftOf, landingOf, orchestratorTerminal, sameThread, threadView } from '@farcooler/glacier-core/select/thread'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { localLine, paneSays } from '../pane'
import { Icon } from '../icons/Icon'
import { useTheme } from '../shared/theme'
import { Glyph, MessageBox, Prose, Question, stylesFor, threadPad, useKeptPlace, type Asking, type Styles } from './thread-parts'

export interface NativeOrchestratorProps {
  words: ThreadWords
  /// The workspace on show: whose orchestrator this is.
  workspace: string
  /// The question is open on the page beside the pane (Needs you): its card shrinks to one line here.
  openOnNeeds(need: Entity<'need'>): boolean
  onOpenNeeds(need: Entity<'need'>): void
  /// Where that question is open, when it isn't Needs you.
  openWhere?(need: Entity<'need'>): string | undefined
  /// The page beside the pane has the window's one primary.
  pagePrimary?: boolean
  onOpenTicket(id: string): void
  onOpenLanding(id: string): void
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
  // The thread has a line for each landing, so they are held whichever page shows, as the web's frame holds them.
  useTopic(useMemo(() => ({ kind: 'landings', workspace }) as const, [workspace]))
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
    words, workspace, styles, theme, onToggle, openOnNeeds: props.openOnNeeds, onOpenNeeds: props.onOpenNeeds, openWhere: props.openWhere, pagePrimary: props.pagePrimary,
    onOpenTicket: props.onOpenTicket, onOpenLanding: props.onOpenLanding, onReply: () => box.current?.focus(), age: props.age, notTaken: () => props.notTaken,
  }), [words, workspace, styles, theme, onToggle, props.openOnNeeds, props.onOpenNeeds, props.openWhere, props.pagePrimary, props.onOpenTicket, props.onOpenLanding, props.age, props.notTaken])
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
          testID="pane-thread"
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
      <MessageBox box={box} text={draft.text} onText={text => actions.draft(workspace, { text, pasted: [], notSent: false })} onSend={submit} testID="pane"
        label={words.composer} sendLabel={words.send} disabled={!says.live} editable={says.live || !terminal} sending={draft.sending} styles={styles} theme={theme}
        instead={says.stopping && (
          <Pressable onPress={() => void stop()} accessibilityRole="button" accessibilityLabel={words.stop} style={[styles.send, styles.stop]}>
            <Icon of="square" like={styles.stopMark} maxFontSizeMultiplier={1.3} />
          </Pressable>
        ) || undefined} />
    </KeyboardAvoidingView>
  )
}

interface Shared extends Asking {
  workspace: string
  onToggle(row: string): void
  onOpenTicket(id: string): void
  onOpenLanding(id: string): void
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
        {row.detail && <Icon of="chevron-down" over={open} like={styles.toolText} color={theme.textFaint} />}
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

/// A landing or a failed gate, with its counts; it opens the landing on Landings.
function LandingLine({ id, shared }: { id: string; shared: Shared }): ReactNode {
  const landing = useSelector(useMemo(() => landingOf(id), [id]))
  if (!landing) return null
  const { styles } = shared
  return (
    <Pressable onPress={() => shared.onOpenLanding(landing.id)} accessibilityRole="button" accessibilityHint={shared.words.openLanding}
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
