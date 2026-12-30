/// The orchestrator's thread (ov-1743; ov-1751's orchestrator page): one
/// virtualized list, bottom-anchored, its rows measured, older rows paged in
/// from the newest as you scroll up, J / K through every line.
///
/// Its lines are the selector's (select/thread.ts): the orchestrator's rows
/// with the landings among them, then a live line per started agent, then
/// each open question as the only filled card. Each line selects its own
/// entity, so an agent's glyph filling or a row growing redraws that line and
/// nothing else.

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

import { Button, Icon, StatusGlyph } from '../../ui'
import { Viewer } from '../../ui/viewer'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { VirtualList } from '../components/list/VirtualList'
import { sameDestination } from '../components/prose/markdown'
import { Prose } from '../components/prose/Prose'
import { agentOf, glyphOf } from '@farcooler/glacier-core/select/agents'
import { rowOf } from '@farcooler/glacier-core/select/board'
import { quietLine, rowsOf, sameThread, threadView, landingOf, needOf, primaryQuestion, refusalOf, sent, type ThreadView } from '@farcooler/glacier-core/select/thread'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import type { Refusal, State } from '@farcooler/glacier-core/store/store'
import type { Entity, NeedAnswer, Press, RowDetail } from '@farcooler/glacier-core/protocol/messages'
import { Picture, RowFiles, useBlobUrl, type Viewing } from './Files'

export interface ThreadProps {
  /// The orchestrator's terminal, or null before there is one.
  terminal: string | null
  /// The workspace on show: whose agents and landings the thread draws.
  workspace?: string
  /// The pane's own `threadView` of that terminal and workspace, so the pane and its thread work the rows out once.
  view?(state: State): ThreadView
  label: string
  /// The pane's words; a thread without them (the budget check) draws its rows only.
  words?: ThreadWords
  /// The question is open on Needs you: its card shrinks to one line here.
  openOnNeeds?(need: Entity<'need'>): boolean
  /// Where a shrunk question is open, in the core's words, when not on Needs you.
  openWhere?(need: Entity<'need'>): string | undefined
  /// The page beside the pane holds the window's one primary: no question card here takes it.
  pagePrimary?: boolean
  /// A question card here starts or stops holding the window's one primary.
  onPrimary?(held: boolean): void
  onOpenNeeds?(need: Entity<'need'>): void
  onOpenLanding?(landing: Entity<'landing'>): void
  onOpenAgent?(agent: Entity<'agent'>): void
  /// A question's Reply: the composer.
  onReply?(): void
  /// Why the last answer wasn't taken, as a sentence (the core's, by way of the app layer).
  notTaken?(refusal: Refusal): string
  /// The time since `ms`, in the core's short form ("6m").
  age?(ms: number): string
}

/// The callbacks every line shares, held still so a line renders only for its own entity.
export interface Lines {
  words?: ThreadWords
  /// An answer that sends nothing (open the agent's terminal, a review's changes): a ticket's page has both places
  /// beside it, so it offers them (ov-1757). Without this only the answers that send are drawn.
  onPlace?(press: Press): void
  hasPlace?(press: Press): boolean
  openWhere?(need: Entity<'need'>): string | undefined
  openOnNeeds(need: Entity<'need'>): boolean
  workspace?: string
  pagePrimary: boolean
  onPrimary(held: boolean): void
  onOpenNeeds(need: Entity<'need'>): void
  onOpenLanding(landing: Entity<'landing'>): void
  onOpenAgent(agent: Entity<'agent'>): void
  onReply(need: Entity<'need'>): void
  notTaken(refusal: Refusal): string
  age(ms: number): string
}

interface ThreadLines extends Lines {
  terminal: string | null
  /// Open or close a call's detail, and make its line the active one.
  onToggle(row: string): void
  onView(viewing: Viewing): void
}

const none = (): void => {}

export function Thread(props: ThreadProps): ReactNode {
  const { terminal } = props
  const { actions, store, sync } = useGlacier()
  const topic = useMemo(() => terminal ? { kind: 'thread', terminal } as const : null, [terminal])
  useTopic(topic)
  const select = useMemo(() => props.view ?? threadView(terminal, props.workspace), [props.view, terminal, props.workspace])
  const view = useSelector(select, sameThread)
  const list = `thread:${terminal ?? ''}`
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  const { lines, quiet } = view
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const [viewing, setViewing] = useState<Viewing | null>(null)
  const onToggle = useCallback((id: string) => {
    actions.activate(list, id)
    actions.open(id, !store.read().ui.opened[id])
  }, [actions, store, list])
  const shared: ThreadLines = useMemo(() => ({
    terminal,
    words: props.words,
    onToggle,
    onView: setViewing,
    openOnNeeds: props.openOnNeeds ?? (() => false),
    openWhere: props.openWhere,
    workspace: props.workspace,
    pagePrimary: props.pagePrimary ?? false,
    onPrimary: props.onPrimary ?? none,
    onOpenNeeds: props.onOpenNeeds ?? none,
    onOpenLanding: props.onOpenLanding ?? none,
    onOpenAgent: props.onOpenAgent ?? none,
    onReply: props.onReply ?? none,
    notTaken: props.notTaken ?? (() => ''),
    age: props.age ?? (() => ''),
  }), [terminal, onToggle, props.words, props.openOnNeeds, props.openWhere, props.workspace, props.pagePrimary, props.onPrimary, props.onOpenNeeds, props.onOpenLanding, props.onOpenAgent, props.onReply, props.notTaken, props.age])
  const row = useCallback((i: number, isActive: boolean) => <Line line={lines[i]} run={quiet[lines[i]]} active={isActive} shared={shared} />, [lines, quiet, shared])
  const onNearStart = useCallback(() => { if (topic) void sync.older(topic) }, [sync, topic])
  // Enter on a line opens what it names: an agent's ticket, a landing, a question open on Needs you, a call's own
  // detail. A question's buttons, a file's and a reply's links are the active line's tab stops instead (the thread is one stop; J / K move between lines).
  const onOpen = useCallback((i: number) => {
    const line = lines[i]
    const id = line.slice(line.indexOf(':') + 1)
    const state = store.read()
    if (line.startsWith('agent:')) {
      const agent = agentOf(id)(state)
      if (agent) shared.onOpenAgent(agent)
    } else if (line.startsWith('landing:')) {
      const landing = landingOf(id)(state)
      if (landing) shared.onOpenLanding(landing)
    } else if (line.startsWith('need:')) {
      const need = needOf(id)(state)
      if (need && shared.openOnNeeds(need)) shared.onOpenNeeds(need)
    } else if (quiet[line] || rowOf(line)(state)?.detail) shared.onToggle(line)
  }, [lines, quiet, store, shared])
  return <>
    <VirtualList
      label={props.label}
      idPrefix="g-thread"
      className="g-thread"
      entry
      count={lines.length}
      keyOf={keyOf}
      row={row}
      estimate={44}
      anchor="bottom"
      activeKey={activeKey}
      onActive={key => actions.activate(list, key)}
      onNearStart={onNearStart}
      onOpen={onOpen}
    />
    {/* Beside the list, so a row that scrolls away as the agent goes on doesn't take its picture with it. */}
    {viewing && props.words && <View {...viewing} words={props.words.files} onClose={() => setViewing(null)} />}
  </>
}

export function View({ blob, ...rest }: Viewing & { words: ThreadWords['files']; onClose(): void }): ReactNode {
  const url = useBlobUrl(blob)
  return url && <Viewer src={url} {...rest} />
}

const Line = memo(function Line(props: { line: string; run?: readonly string[]; active: boolean; shared: ThreadLines }): ReactNode {
  const { line, run, active, shared } = props
  if (run) return <QuietLine id={line} run={run} active={active} shared={shared} />
  const colon = line.indexOf(':')
  const prefix = colon > 0 ? line.slice(0, colon) : ''
  const id = line.slice(colon + 1)
  if (prefix === 'agent') return <AgentLine id={id} active={active} shared={shared} />
  if (prefix === 'need') return <Question id={id} active={active} shared={shared} />
  if (prefix === 'landing') return <LandingLine id={id} active={active} shared={shared} />
  return <Row id={line} active={active} shared={shared} />
})

function Row(props: { id: string; active: boolean; shared: ThreadLines }): ReactNode {
  const { terminal, words, onView } = props.shared
  const select = useMemo(() => rowOf(props.id), [props.id])
  const row = useSelector(select)
  if (!row) return null
  if (row.kind === 'tool' && row.detail) return <Call id={props.id} text={row.text} state={row.state} detail={row.detail} active={props.active} onToggle={props.shared.onToggle} />
  return (
    <div className="g-thread-row" data-kind={row.kind} data-state={row.state} data-active={props.active}>
      {row.kind === 'tool' && <span className="g-tool-mark" data-state={row.state} aria-hidden />}
      <RowBody row={row} terminal={terminal} words={words} active={props.active} onView={onView} />
      {row.note && <span className="g-row-note">{row.note}</span>}
    </div>
  )
}

/// What a row says and the files it draws: here, and in a ticket's Activity
/// (ov-1757). A reply is Markdown; anything else is as written.
export function RowBody({ row, terminal, words, active, onView }: {
  row: Entity<'row'>; terminal: string | null; words?: ThreadWords; active: boolean; onView(viewing: Viewing): void
}): ReactNode {
  // The active line's links, buttons and scrolling boxes are the tab stops after the thread.
  const stop = active ? 0 : -1
  const { files } = row
  const drawn = useMemo(() => terminal && words ? { terminal, words: words.files, stop, onView } as const : null, [terminal, words, stop, onView])
  // A reply's picture is the file the agent sent under that name, and nothing else: no address it wrote is ever loaded.
  const image = useCallback((src: string, alt: string) => {
    const file = files?.find(held => held.src !== undefined && sameDestination(held.src, src))
    return file && drawn ? <Picture {...drawn} file={file} alt={alt} /> : null
  }, [files, drawn])
  if (row.kind === 'prose') return <Prose text={row.text} stop={stop} image={image} />
  return <>
    {row.text && <span className="g-row-text">{row.text}</span>}
    {files && drawn && <RowFiles {...drawn} files={files} />}
  </>
}

/// A call with something behind its line (ov-1895): a press, or Enter, opens
/// what it was called with, what it changed and what it answered, as the old
/// chat's did. Which are open is the store's, so a line scrolled away comes
/// back as it was left.
function Call(props: { id: string; text: string; state?: string; detail: RowDetail; active: boolean; onToggle(row: string): void }): ReactNode {
  const { id, detail, active } = props
  const open = useSelector(useCallback(state => state.ui.opened[id] === true, [id]))
  const stop = active ? 0 : -1
  return (
    <div className="g-thread-row g-call" data-kind="tool" data-state={props.state} data-active={active}>
      <button type="button" className="g-call-line" tabIndex={-1} aria-expanded={open} onClick={() => props.onToggle(id)}>
        <span className="g-tool-mark" data-state={props.state} aria-hidden />
        <span className="g-row-text">{props.text}</span>
        <Icon of="chevron-down" />
      </button>
      {open && <div className="g-detail">
        <span className="g-detail-name">{detail.name}</span>
        {detail.input && <pre tabIndex={stop}>{detail.input}</pre>}
        {detail.diff?.map((lines, at) => <pre key={at} className="g-diff" tabIndex={stop}>{lines.map((line, i) =>
          <span key={i} data-side={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : undefined}>{line}{'\n'}</span>)}</pre>)}
        {detail.result && <pre tabIndex={stop}>{detail.result}</pre>}
      </div>}
    </div>
  )
}

/// Turns nobody typed, one or several in a row (ov-2229): one quiet line that opens to what each says.
function QuietLine(props: { id: string; run: readonly string[]; active: boolean; shared: ThreadLines }): ReactNode {
  const { id, run, active, shared } = props
  const rows = useSelector(useMemo(() => rowsOf(run), [run]), sameItems)
  const open = useSelector(useCallback(state => state.ui.opened[id] === true, [id]))
  return (
    <div className="g-thread-row g-call" data-kind="notice" data-active={active}>
      <button type="button" className="g-call-line" tabIndex={-1} aria-expanded={open} onClick={() => shared.onToggle(id)}>
        <span className="g-row-text">{quietLine(rows, shared.words?.quiet)}</span>
        <Icon of="chevron-down" />
      </button>
      {open && <QuietRows rows={rows} {...shared} active={active} />}
    </div>
  )
}

/// What a quiet line opens to: each turn's words, under its own name and time when there are several.
export function QuietRows({ rows, ...shown }: { rows: readonly Entity<'row'>[]; terminal: string | null; words?: ThreadWords; active: boolean; onView(viewing: Viewing): void }): ReactNode {
  return <div className="g-quiet">{rows.map(row => (
    <div key={row.id}>
      {rows.length > 1 && <span className="g-detail-name">{quietLine([row], shown.words?.quiet)}</span>}
      <RowBody row={row} terminal={shown.terminal} words={shown.words} active={shown.active} onView={shown.onView} />
    </div>
  ))}</div>
}

/// One live line per started agent (ov-1751): its glyph fills and its words
/// change in place as the core sends them.
function AgentLine(props: { id: string; active: boolean; shared: Lines }): ReactNode {
  const select = useMemo(() => agentOf(props.id), [props.id])
  const agent = useSelector(select)
  // An ask answered a moment ago leaves the line, and its glyph, saying what comes after (ov-1755).
  const glyph = useSelector(useMemo(() => glyphOf(props.id), [props.id]))
  if (!agent?.line || !glyph) return null
  const line = glyph === agent.glyph ? agent.line : agent.calmLine ?? agent.line
  return (
    <div className="g-thread-row g-live" data-kind="agent" data-active={props.active}>
      <button type="button" className="g-live-button" tabIndex={-1} onClick={() => props.shared.onOpenAgent(agent)}>
        <StatusGlyph status={glyph} progress={agent.progress} />
        <span className="g-live-text">
          <span className="g-live-line">{line}</span>
          <span className="g-live-detail">{agent.label}</span>
        </span>
      </button>
    </div>
  )
}

/// One line per landing or failed gate, with its counts; it opens the landing
/// on Landings.
function LandingLine(props: { id: string; active: boolean; shared: Lines }): ReactNode {
  const select = useMemo(() => landingOf(props.id), [props.id])
  const landing = useSelector(select)
  if (!landing) return null
  return (
    <div className="g-thread-row g-landing" data-kind="landing" data-failed={landing.failed || undefined} data-active={props.active}>
      <button type="button" className="g-live-button" tabIndex={-1} title={props.shared.words?.openLanding} onClick={() => props.shared.onOpenLanding(landing)}>
        {landing.failed ? <StatusGlyph status="fail" /> : <Icon of="git-merge" />}
        <span className="g-live-text">
          <span className="g-live-line">{landing.text}</span>
          {landing.detail && <span className="g-live-detail">{landing.detail}</span>}
        </span>
        <span className="g-time">{landing.time}</span>
      </button>
    </div>
  )
}

/// A question (ov-1751): the thread's one filled card, with its answer
/// buttons. The one the core marks primary is the window's one primary; with
/// several open, only the newest card's (the others' are secondary), and none
/// while the page beside the pane holds the window's primary. An item the
/// core marks none on (the Chrome choice, a decision's options) has no filled
/// button: the choice is the person's. While Needs you has it open it shrinks
/// to one line here, so the window draws it once. An answer in either place
/// drops it from the store, which clears both; a refused one is back, saying
/// so in the core's words.
export function Question(props: { id: string; active: boolean; shared: Lines }): ReactNode {
  const { shared } = props
  const { actions } = useGlacier()
  const select = useMemo(() => needOf(props.id), [props.id])
  const need = useSelector(select)
  const selectPrimary = useMemo(() => primaryQuestion(shared.openOnNeeds, shared.workspace), [shared.openOnNeeds, shared.workspace])
  const primary = useSelector(selectPrimary) === props.id && !shared.pagePrimary
  const selectRefusal = useMemo(() => refusalOf(props.id), [props.id])
  const refusal = useSelector(selectRefusal)
  const [answering, setAnswering] = useState<string | null>(null)
  // Told from here, so the page's own action yields only while the card is drawn.
  const answers = !need ? [] : shared.onPlace
    ? need.answers.filter(({ press }) => (press.how !== 'open' && press.how !== 'changes') || shared.hasPlace?.(press)) : sent(need)
  const holds = primary && answers.length > 0 && !shared.openOnNeeds(need!)
  const { onPrimary } = shared
  useEffect(() => {
    if (!holds) return
    onPrimary(true)
    return () => onPrimary(false)
  }, [holds, onPrimary])
  // On its ticket's page a question with nothing to press here is still said; in the pane it is Needs you's.
  if (!need || (!answers.length && !shared.onPlace)) return null
  const who = need.who ?? `${need.about} ${need.key}`
  if (shared.openOnNeeds(need)) {
    return (
      <div className="g-thread-row g-question-line" data-kind="question" data-shrunk data-active={props.active}>
        <button type="button" className="g-live-button" tabIndex={-1} onClick={() => shared.onOpenNeeds(need)}>
          <StatusGlyph status="ask" />
          <span className="g-live-line">{need.who}: {need.text}</span>
          <span className="g-time">{shared.openWhere?.(need) ?? shared.words?.openOnNeeds}</span>
        </button>
      </div>
    )
  }
  // The active line's buttons are tab stops after the thread; the others are reached by moving to their line.
  const stop = props.active ? 0 : -1
  const answer = async (option: NeedAnswer): Promise<void> => {
    const { press } = option
    if (press.how === 'open' || press.how === 'changes') return shared.onPlace?.(press)
    setAnswering(option.id)
    const ok = await actions.answer(need.id, press)
    // On success the card has gone with the item; on a refusal it is back, and its buttons with it.
    if (!ok) setAnswering(null)
  }
  const notTaken = refusal && shared.notTaken(refusal)
  return (
    <div className="g-thread-row" data-kind="question" data-active={props.active}>
      <section className="g-question" aria-label={who}>
        <header className="g-question-head">
          <StatusGlyph status="ask" />
          <span className="g-question-who">{who}</span>
          <span className="g-time">{shared.age(need.since)}</span>
        </header>
        {need.text.split(/\n\s*\n/).filter(part => part.trim()).map((part, i) => <p key={i} className={i ? 'g-question-more' : 'g-question-text'}>{part}</p>)}
        {need.detail && <p className="g-question-detail">{need.detail}</p>}
        <div className="g-question-actions">
          {answers.map(option => (
            <Button key={option.id} variant={primary && option.marked ? 'primary' : 'secondary'} loading={answering === option.id} tabIndex={stop}
              disabled={answering !== null && answering !== option.id} data-destructive={option.destructive || undefined}
              onClick={() => void answer(option)}>{option.title}</Button>
          ))}
          {shared.words && (!shared.onPlace || need.reply) && <Button variant="ghost" tabIndex={stop} onClick={() => shared.onReply(need)}>{shared.words.reply}</Button>}
        </div>
        {notTaken && <p className="g-question-refused" role="alert">{notTaken}</p>}
      </section>
    </div>
  )
}
