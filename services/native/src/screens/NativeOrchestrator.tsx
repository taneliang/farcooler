/// The orchestrator pane in React Native primitives (ov-1981, ov-1945's plan
/// item 14): the port of services/web/src/client/glacier/screens/
/// Orchestrator.tsx and Thread.tsx. It reads the same store through the same
/// selectors (select/thread.ts, select/agents.ts) and writes through the same
/// actions (`say`, `stop`, `answer`); only the drawing is new. The words are
/// the core's (`glacierWords`' `thread`).
///
/// - The thread is one bottom-anchored list (an inverted list), its older
///   rows paged in from the runner as it scrolls up. Its lines are the
///   selector's: the orchestrator's rows with the landings among them, a live
///   line per started agent, then each open question as the one filled card.
///   Each line selects its own entity, so a row growing redraws that row. The
///   person's words are bubbles in the accent, the agent's are plain on the
///   ground, and lines that open something share the lists' cards (ov-2094).
/// - A tool call with something behind it opens to what it was called with,
///   changed and answered, as on the web; which are open is the store's.
/// - The list reaches from the window's top to the keyboard, behind the chat's head and behind the box, which float over
///   it (ov-2255, behind.tsx). Its content keeps clear of both at rest.
/// - The composer is a native box. What is typed is the store's, by
///   workspace, so leaving the pane (a phone's screen) loses none of it. Sent,
///   it is a bubble in the thread at once, and what becomes of it is said there
///   (outgoing.tsx, ov-2236). Send is Stop while the orchestrator works and the
///   box is empty.
/// - First run: what it does, and three asks. With nothing running in the
///   orchestrator's place (ov-1896): why, and Restart or Start.
///
/// - Turned, the list keeps the line at the top of the view there (ov-2025),
///   though every row wraps anew. Put away over the work it keeps it too (ov-2168).
///
/// - Photos and files chosen from the system's pickers wait above the box and
///   go with the message (ov-2112); a message can be files alone.
///
/// - A picture an agent sent, or the person did, is drawn in its row and opens
///   full screen (ov-2205, pictures.tsx and viewer.tsx).
///
/// What it leaves to later tickets: saving any other file, which is a name and
/// a size, and the web's keys (J / K, ⌘J), which come with a hardware keyboard on iPad.

import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react'
import { KeyboardAvoidingView, Pressable, StyleSheet, type LayoutChangeEvent, type TextInput, View } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { agentOf, glyphOf, launchOf, seatOf } from '@farcooler/glacier-core/select/agents'
import { rowOf } from '@farcooler/glacier-core/select/board'
import { usePosting, waysPast, type Posting } from '@farcooler/glacier-core/select/compose'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { toThread, withOutgoing } from '@farcooler/glacier-core/select/outgoing'
import { ticketOf } from '@farcooler/glacier-core/select/landings'
import { ownQuestion } from '@farcooler/glacier-core/select/needs'
import { draftOf, landingOf, needOf, orchestratorHeld, orchestratorTerminal, rowsOf, sameThread, threadView } from '@farcooler/glacier-core/select/thread'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { inCard, localLine, paneSays } from '../pane'
import { FilesOver } from '../mac/hands'
import { Icon } from '../icons/Icon'
import { lineUnder, partOf } from '../shared/group'
import { useLarge } from '../shared/large'
import { Selectable } from '../shared/selectable'
import { Text } from '../shared/text'
import { useTheme } from '../shared/theme'
import { testSetup } from '../test-setup'
import { Bar, Behind, CLEAR } from './behind'
import { ConnectionLine, useSendHeld, useSpins } from './Connection'
import { Follows, RISES, Uncovered } from './follows'
import { KeptList, type KeptListHandle } from './kept-list'
import { useKeyboardClosed } from './keyboard-closed'
import { KitButton } from './kit-button'
import { LineGlyph } from './needs-kit'
import { RoundButton } from './message-field'
import { OutgoingBubble, useNewest } from './outgoing'
import { Spinner } from './spinner'
import { LineRow, LineWords, MessageBox, NotSent, Question, QuietLine, RowBody, Turn, stylesFor, type Asking, type Styles } from './thread-parts'
import { ViewerHost } from './viewer'

/// A landing in the work: on its ticket's page where it has one ticket.
export interface LandingThing { kind: 'landing'; id: string; ticket: string | null }

export interface NativeOrchestratorProps {
  words: ThreadWords
  /// The workspace on show: whose orchestrator this is.
  workspace: string
  /// A question that isn't the orchestrator's own is a line here, which opens it where it is asked (docs/app-navigation.md).
  onOpenNeed(need: Entity<'need'>): void
  onOpenTicket(id: string): void
  onOpenLanding(landing: LandingThing): void
  age(ms: number): string
  /// Why an answer wasn't taken, as a sentence.
  notTaken(refusal: Refusal): string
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
  const reads = terminal === null ? `agents:${workspace}` : `thread:${terminal}`
  const opening = useSelector(state => state.topics[reads]?.status !== 'live')
  const spins = useSpins()
  const seat = useSelector(useMemo(() => seatOf(workspace), [workspace]))
  const draft = useSelector(useMemo(() => draftOf(workspace), [workspace]))
  const says = paneSays(view, draft, seat, terminal, opening, words)
  // While a kept list is on show nothing is sent, and the pane says why (ov-2207). The room for that stays once it was
  // said: the thread would drop as the list came up to date, just as its answer buttons turn on.
  const held = useSendHeld()
  const why = useRef<string | null>(null)
  if (held) why.current = held
  const keyboard = useKeyboardClosed()
  const { log } = props
  const compose = usePosting<ComponentRef<typeof TextInput>>(workspace, toThread(terminal ?? ''), terminal && !seat ? async (text, files, unheard, waiting, over) => {
    const why = await actions.say(terminal, text, [], files, unheard, waiting, over)
    log?.('runner: sent', { ok: why === null, why })
    return why
  } : null, terminal)
  const boxHeld = useSelector(useMemo(() => orchestratorHeld(workspace), [workspace]))
  const { box } = compose
  // A bubble is drawn again only as it changes, not as the box is typed in.
  const latest = useRef(compose)
  latest.current = compose
  const sends = !!compose.again && !held
  const goesPast = !!compose.past && !held
  const posting = useMemo((): Shared['posting'] => ({ draftKey: workspace, again: sends ? id => latest.current.again?.(id) : null, takeBack: id => latest.current.takeBack(id), remove: id => latest.current.remove(id),
    past: goesPast ? { look: async (id, how) => await latest.current.past?.look(id, how) ?? null, go: (id, over) => latest.current.past?.go(id, over) } : null }), [workspace, sends, goesPast])

  // Until the runner has it: the button says so, and takes no second press.
  const [halting, setHalting] = useState(false)
  const stop = async (): Promise<void> => {
    if (!terminal) return
    const { turn } = view
    actions.draft(workspace, { notStopped: null })
    setHalting(true)
    const word = await actions.stop(terminal).finally(() => setHalting(false))
    if (word !== null) actions.draft(workspace, { notStopped: { word, turn } })
  }
  const ask = (text: string): void => {
    if (says.live && !held) void compose.send(text, [])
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
  /// The questions drawn as a line: every one but the orchestrator's own.
  const elsewhere = useCallback((need: Entity<'need'>) => !ownQuestion(store.read(), need, workspace), [store, workspace])
  const shared: Shared = useMemo(() => ({
    words, workspace, terminal, posting, styles, theme, onToggle, openOnNeeds: elsewhere, onOpenNeeds: props.onOpenNeed, openWhere: need => need.task ? words.openOnTicket : undefined,
    onOpenTicket: props.onOpenTicket, onOpenLanding: props.onOpenLanding, onReply: () => box.current?.focus(), age: props.age, notTaken: props.notTaken,
  }), [words, workspace, terminal, posting, styles, theme, onToggle, elsewhere, props.onOpenNeed, props.onOpenTicket, props.onOpenLanding, props.age, props.notTaken])
  // Newest first, for the inverted list: it stays at the bottom as lines arrive.
  const { out } = draft
  const newestFirst = useMemo(() => [...withOutgoing(view.lines, out, toThread(terminal ?? ''))].reverse(), [view.lines, out, terminal])
  const thread = useRef<KeptListHandle>(null)
  useNewest(thread, newestFirst)
  const { quiet } = view
  const shrunkKeys = useSelector(useCallback(state => newestFirst.filter(line => {
    const need = line.startsWith('need:') && needOf(line.slice(5))(state)
    return need && !ownQuestion(state, need, workspace)
  }).join('\n'), [newestFirst, workspace]))
  const shrunk = useMemo(() => new Set(shrunkKeys.split('\n')), [shrunkKeys])
  const line = useCallback((index: number) => {
    const { first = true, last = true } = inCard(newestFirst, index, shrunk) ?? {}
    return <Line line={newestFirst[index]} run={quiet[newestFirst[index]]} first={first} last={last} shared={shared} />
  }, [newestFirst, quiet, shrunk, shared])
  const older = useCallback(() => { if (topic) void sync.older(topic) }, [sync, topic])

  // How far the list reaches past its place, each way: to the window's top and to under the box.
  const behind = useContext(Behind)
  const [banners, setBanners] = useState(0)
  const [foot, setFoot] = useState(0)
  // And past the window's top, by as much as the keyboard takes of it: the list goes up with the box, as tall as it was (follows.tsx).
  const [covers, setCovers] = useState(0)
  const tall = (set: (height: number) => void) => ({ nativeEvent: { layout } }: LayoutChangeEvent): void => set(layout.height)
  const above = behind.over + banners, below = behind.under + foot
  const [top, bottom] = [(above ? above + CLEAR : 0) + covers, below]
  const listed = !says.firstRun && !(opening && !view.lines.length)
  const { shown } = behind
  useEffect(() => { if (listed) shown() }, [listed, shown])
  // Turned over, the list's own top is the screen's foot.
  const insets = useMemo(() => ({ contentContainerStyle: { paddingTop: bottom, paddingBottom: top }, scrollIndicatorInsets: { top: bottom, bottom: top }, before: bottom, over: top }), [top, bottom])

  return (
    <FilesOver style={styles.pane}><KeyboardAvoidingView testID="above-keyboard" ref={keyboard.avoiding} style={styles.pane} behavior="padding" keyboardVerticalOffset={0} enabled={!RISES}>
      {/* Over the list, which reaches past them to the window's top. */}
      <View style={[over.banners, { backgroundColor: theme.bgPanel }]} onLayout={tall(setBanners)}>
        {props.local !== null && <Text testID="pane-local" style={styles.local}>{localLine(props.local)}</Text>}
        <ConnectionLine topic={reads} />
      </View>
      <Follows onCovers={setCovers}>
      {says.firstRun ? (
        <Uncovered><View style={styles.first}>
          <Text style={styles.firstText}>{words.firstRun.intro}</Text>
          <Text style={styles.firstText}>{words.firstRun.prompt}</Text>
          <View>{words.firstRun.asks.map((text, i, all) => {
            const last = i === all.length - 1
            return (
              <View key={text} style={[partOf(theme, i === 0, last), styles.askPart]}>
                <Pressable onPress={() => ask(text)} accessibilityRole="button" android_ripple={theme.ripple ? { color: theme.ripple } : undefined}
                  style={({ pressed }) => [styles.live, pressed && !theme.ripple && styles.pressed]}><Text style={styles.text}>{text}</Text></Pressable>
                {lineUnder(theme, last, 0) && <View style={lineUnder(theme, last, 0)} />}
              </View>
            )
          })}</View>
          {!terminal && !seat && <Text style={styles.muted}>{words.noOrchestrator}</Text>}
        </View></Uncovered>
      ) : opening && !view.lines.length ? (
        <Uncovered><View style={styles.center}>{spins && <Spinner />}</View></Uncovered>
      ) : (
        <View style={over.reach}><View style={[over.list, { top: -above, bottom: -below }]}><ViewerHost><KeptList
          {...insets}
          automaticallyAdjustsScrollIndicatorInsets={false}
          ref={thread}
          inverted
          lines={newestFirst}
          row={line}
          testID="pane-thread"
          accessibilityLabel={words.thread}
          onEndReached={older}
          onEndReachedThreshold={0.5}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
        /></ViewerHost></View></View>
      )}
      <Bar end="bottom" onLayout={tall(setFoot)}>
      {seat && !opening && <Seat seat={seat} workspace={workspace} styles={styles} />}
      {says.doing && <Text style={styles.doing} accessibilityLiveRegion="polite">{says.doing}…</Text>}
      {boxHeld && !draft.out?.some(each => each.state === 'failed' && waysPast(each.why).length) && <Text testID="pane-box-held" style={styles.doing} accessibilityLiveRegion="polite">{boxHeld}</Text>}
      {says.notAttached && <NotSent said={says.notAttached} styles={styles} />}
      {notStopped && <NotSent said={notStopped} styles={styles} />}
      {why.current !== null &&
        <Text testID="pane-held" style={[styles.held, !held && styles.unsaid]} accessibilityElementsHidden={!held} importantForAccessibility={held ? 'auto' : 'no-hide-descendants'}>{why.current}</Text>}
      <MessageBox compose={compose} testID="pane" files={words} attach
        label={words.composer} onBlur={keyboard.blurred} sendLabel={words.send} disabled={!says.live || !!held} editable={says.live || !terminal} styles={styles}
        instead={says.stopping ? <RoundButton of="square" stop label={words.stop} testID="pane-stop" busy={halting} onPress={() => void stop()} /> : undefined} />
      </Bar>
      </Follows>
    </KeyboardAvoidingView></FilesOver>
  )
}

const over = StyleSheet.create({
  banners: { zIndex: 1 },
  reach: { flex: 1, minHeight: 0 },
  list: { position: 'absolute', left: 0, right: 0 },
})

interface Shared extends Asking {
  workspace: string
  /// Whose rows these are.
  terminal: string | null
  posting: Pick<Posting<unknown>, 'draftKey' | 'again' | 'takeBack' | 'remove' | 'past'>
  onToggle(row: string): void
  onOpenTicket(id: string): void
  onOpenLanding(landing: LandingThing): void
}

/// `first` and `last` are where the line is in the card it shares.
const Line = memo(function Line({ line, run, first, last, shared }: { line: string; run?: readonly string[]; first: boolean; last: boolean; shared: Shared }): ReactNode {
  testSetup?.slides.drew()
  if (run) return <Quiet id={line} run={run} shared={shared} />
  const colon = line.indexOf(':')
  const prefix = colon > 0 ? line.slice(0, colon) : ''
  const id = line.slice(colon + 1)
  if (prefix === 'agent') return <AgentLine id={id} first={first} last={last} shared={shared} />
  if (prefix === 'need') return <Question id={id} first={first} last={last} shared={shared} />
  if (prefix === 'landing') return <LandingLine id={id} first={first} last={last} shared={shared} />
  if (prefix === 'out') return <OutgoingBubble id={id} posting={shared.posting} refused={shared.words.refused} over={shared.words.over} bubble={shared.styles.turn} said={shared.styles.turnText} />
  return <Row id={line} shared={shared} />
})

/// The check-ins and notices in a row that `id` begins, as one line.
function Quiet({ id, run, shared }: { id: string; run: readonly string[]; shared: Shared }): ReactNode {
  const rows = useSelector(useMemo(() => rowsOf(run), [run]), sameItems)
  const open = useSelector(useCallback(state => state.ui.opened[id] === true, [id]))
  const { styles, theme, terminal, words } = shared
  return <View style={styles.row}><QuietLine rows={rows} open={open} onToggle={() => shared.onToggle(id)} terminal={terminal} words={words} styles={styles} theme={theme} /></View>
}

function Row({ id, shared }: { id: string; shared: Shared }): ReactNode {
  testSetup?.slides.drew()
  const row = useSelector(useMemo(() => rowOf(id), [id]))
  const open = useSelector(useCallback(state => state.ui.opened[id] === true, [id]))
  const { workspace } = shared
  const delivered = useSelector(useCallback(state => state.ui.drafts[workspace]?.delivered === id, [workspace, id]))
  const large = useLarge()
  const { styles, theme, terminal, words } = shared
  if (!row) return null
  if (row.kind === 'turn') return <Turn row={row} delivered={delivered} terminal={terminal} words={words} styles={styles} />
  if (row.kind === 'tool') {
    const mark = row.state === 'fail' ? theme.danger : row.state === 'run' ? theme.accent : theme.textFaint
    const line = (
      <View style={styles.tool}>
        <View style={[styles.toolMark, { backgroundColor: row.state === 'run' ? 'transparent' : mark, borderColor: mark }]} />
        <Text style={styles.toolText} numberOfLines={open ? undefined : large ? 3 : 1}>{row.text}</Text>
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
            <Selectable style={styles.detailName}>{detail.name}</Selectable>
            {detail.input && <Selectable style={styles.pre}>{detail.input}</Selectable>}
            {detail.diff?.map((lines, at) => (
              <Selectable key={at} style={styles.pre}>{lines.map((text, i) => (
                <Text key={i} style={text.startsWith('+') ? styles.add : text.startsWith('-') ? styles.del : undefined}>{text}{'\n'}</Text>
              ))}</Selectable>
            ))}
            {detail.result && <Selectable style={styles.pre}>{detail.result}</Selectable>}
          </View>
        )}
      </View>
    )
  }
  return (
    <View style={styles.row}>
      <RowBody row={row} terminal={terminal} words={words} styles={styles} />
      {row.note && <Selectable style={styles.note}>{row.note}</Selectable>}
    </View>
  )
}

/// One live line per started agent: its glyph fills and its words change in place.
interface CardLine { id: string; first: boolean; last: boolean; shared: Shared }
function AgentLine({ id, first, last, shared }: CardLine): ReactNode {
  const agent = useSelector(useMemo(() => agentOf(id), [id]))
  // An ask answered a moment ago leaves the line saying what comes after (ov-1755).
  const glyph = useSelector(useMemo(() => glyphOf(id), [id]))
  if (!agent?.line || !glyph) return null
  const line = glyph === agent.glyph ? agent.line : agent.calmLine ?? agent.line
  const { styles } = shared
  return (
    <LineRow first={first} last={last} onPress={() => agent.ticket && shared.onOpenTicket(agent.ticket)} styles={styles} theme={shared.theme}>
      <LineGlyph status={glyph} progress={agent.progress} />
      <LineWords words={line} lines={2} sub={agent.label} styles={styles} />
    </LineRow>
  )
}

/// A landing or a failed gate, with its counts; it opens the landing on Landings.
function LandingLine({ id, first, last, shared }: CardLine): ReactNode {
  const landing = useSelector(useMemo(() => landingOf(id), [id]))
  // The thread's line has no tickets, and the list of landings does.
  const only = useSelector(useMemo(() => ticketOf(id), [id]))
  if (!landing) return null
  const { styles } = shared
  return (
    <LineRow first={first} last={last} hint={shared.words.openLanding} onPress={() => shared.onOpenLanding({ kind: 'landing', id: landing.id, ticket: only })} styles={styles} theme={shared.theme}>
      <LineGlyph status={landing.failed ? 'fail' : 'done'} />
      <LineWords words={landing.text} lines={2} sub={landing.detail} end={landing.time} styles={styles} />
    </LineRow>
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
        {restart && <KitButton variant="secondary" label={restart.label} name={restart.name} disabled={!!restart.refused || busy} busy={restarting?.sending}
          onPress={() => void actions.restart(restart.terminal)} />}
        {start && start.agents[0] && <KitButton variant={restart ? 'ghost' : 'secondary'} label={`${start.label} · ${start.agents[0].label}`} disabled={!!start.refused || busy}
          busy={starting?.sending} onPress={() => void actions.startOrchestrator(workspace, start.agents[0].id)} />}
      </View>
      {why && <Text style={styles.muted}>{why}</Text>}
    </View>
  )
}
