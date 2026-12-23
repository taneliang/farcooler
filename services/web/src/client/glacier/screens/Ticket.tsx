/// A ticket's page (ov-1757; ov-1751 §3, ticket.html): where you follow one
/// agent. The head (Back to the Board, Stop, ⋯), the title, the state line,
/// then four tabs: Activity, Terminal, Brief and Changes. Above 1440 px the
/// Brief stands beside the Activity and has no tab.
///
/// - The page reads `ticket:<id>` (its record and newest notes) and, while an
///   agent is on it, that agent's thread. Both stay open whatever the tab, so
///   switching tabs reads nothing; a change arrives as the runner's event.
/// - A ticket can have several agents. Everything here (the thread, the
///   Terminal tab, the composer, Stop, Rename, Close, Restart) is about one:
///   the one asked for (`agent`), else the newest (`agentOfTicket`).
/// - With no agent on it, the Terminal tab offers to start one (ov-2033), and
///   its terminal takes the offer's place there once it runs.
/// - Terminal and Changes are the caller's to draw (`terminal`, `changes`):
///   a terminal is made when its tab opens and gone when it closes, and this
///   layer never touches one.
/// - The composer messages the agent while one runs, and adds a note when
///   none does; its placeholder says which. A browser that may only look has
///   no composer, Stop, Terminal or Changes.
///
/// Every word is the core's: the entities' own, and `words`.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'

import { Button, Dialog, EmptyState, Field, IconButton, Menu, Skeleton, StatusGlyph, Tabs, type MenuEntry } from '../../ui'
import { fill, type TicketWords } from '../components/ticket-words'
import type { ThreadWords } from '../components/composer/words'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { agentOf, agentOfTicket, glyphOf, launchOf } from '@farcooler/glacier-core/select/agents'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { BRIEF_BESIDE_MIN } from '@farcooler/glacier-core/select/layout'
import { activityView, changedFiles, pageOf, sameActivity } from '@farcooler/glacier-core/select/ticket'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { Activity } from './Activity'
import { Composer, useCompose, NotSent } from './Composer'

export type MenuAction = 'worktree' | 'files' | 'runs' | 'copy'

export interface TicketProps {
  /// The ticket, by id, and the runner it is on when that isn't the one in front.
  ticket: string
  runner?: string
  /// The tab showing, by the core's id; null for Activity. `files` is Changes at its file browser.
  tab: string | null
  onTab(tab: string | null): void
  /// The agent asked for, by its terminal, and a question's Open Terminal: that terminal's tab.
  agent: string | null
  onTerminal(terminal: string): void
  words: TicketWords
  /// The pane's words, for a question's card.
  thread?: ThreadWords
  /// Where the crumb goes, and its name.
  crumb: { label: string; href?: string; go(): void }
  /// Back, as a phone's arrow and its name.
  back: { label: string; go(): void }
  phone?: boolean
  age(ms: number): string
  notTaken?(refusal: Refusal): string
  notStopped?(word: string): string
  /// A question's Reply: where it is written (Needs you).
  onReply?(need: Entity<'need'>): void
  /// A question here starts or stops holding the window's one primary, and the questions start or stop being drawn.
  onPrimary?(held: boolean): void
  onAsks?(shown: boolean): void
  /// The ticket's worktree while the page is open, for a New Terminal opened from it; null for none.
  onWorktree?(worktree: string | null): void
  /// Resolves whether it was done: Copy link says so only then.
  onMenu(action: MenuAction, page: Entity<'page'>): Promise<boolean>
  /// The agent's terminal, drawn while its tab is open.
  terminal(agent: Entity<'agent'>, page: Entity<'page'>): ReactNode
  /// The review, at the changes or at the files.
  changes(page: Entity<'page'>, files: boolean): ReactNode
}

const onResize = (notify: () => void): (() => void) => {
  window.addEventListener('resize', notify)
  return () => window.removeEventListener('resize', notify)
}
const beside = (): boolean => window.innerWidth >= BRIEF_BESIDE_MIN

export function Ticket(props: TicketProps): ReactNode {
  const { ticket, runner = '', words, phone, onTab, agent: chosen } = props
  const { actions } = useGlacier()
  const topic = useMemo(() => ({ kind: 'ticket', id: ticket, ...(runner ? { runner } : {}) }) as const, [ticket, runner])
  useTopic(topic)
  const page = useSelector(useMemo(() => pageOf(ticket), [ticket]))
  const agentId = useSelector(useMemo(() => agentOfTicket(runner ? null : ticket, chosen), [ticket, runner, chosen]))
  const agent = useSelector(useMemo(() => agentOf(agentId ?? ''), [agentId]))
  const terminal = agent?.terminal ?? null
  useTopic(terminal ? { kind: 'thread', terminal } : null)
  const review = page?.review
  const counted = page?.worktree && review?.changes ? { kind: 'changed', ticket, worktree: page.worktree } as const : null
  useTopic(counted)
  const files = useSelector(useMemo(() => changedFiles(ticket), [ticket]))
  const wide = useSyncExternalStore(onResize, beside, beside) && !phone

  // Opened: read on every device, as far as the runner's clock had it.
  const seen = page?.seen
  const workspace = page?.workspace
  useEffect(() => {
    if (seen && workspace) actions.seen(workspace, ticket, seen)
  }, [actions, seen, workspace, ticket])

  const { onWorktree } = props
  const worktree = page?.worktree ?? null
  useEffect(() => {
    onWorktree?.(worktree)
    return () => onWorktree?.(null)
  }, [onWorktree, worktree])

  const tabs = useMemo(() => (page?.tabs ?? []).filter(tab => !(wide && tab.id === 'brief'))
    .map(tab => (tab.id === 'changes' && files ? { ...tab, count: files } : tab)), [page?.tabs, wide, files])
  // A tab this ticket doesn't offer (a link to Changes, to a reader; Brief once it is beside) is the first.
  const asked = props.tab === 'files' && review?.files ? 'files' : props.tab
  const lit = asked === 'files' ? 'changes' : asked
  const tab = asked === 'files' ? 'files' : tabs.find(each => each.id === lit)?.id ?? 'activity'

  const view = useSelector(useMemo(
    () => activityView(ticket, terminal, { ticket: `ticket:${ticket}${runner ? `@${runner}` : ''}`, thread: terminal && `thread:${terminal}` }, runner),
    [ticket, terminal, runner]), sameActivity)
  const running = !!agent && !agent.stopped
  // Each is about the agent it was asked of, whichever the page shows by then.
  const [notStopped, setNotStopped] = useState<{ terminal: string; words: string } | null>(null)
  const stop = async (): Promise<void> => {
    if (!terminal) return
    setNotStopped(null)
    const word = await actions.stop(terminal)
    const words = word === null ? undefined : props.notStopped?.(word)
    if (words) setNotStopped({ terminal, words })
  }
  const [dialog, setDialog] = useState<{ what: 'rename' | 'close'; agent: Entity<'agent'> } | null>(null)
  const [copied, setCopied] = useState(0)

  if (page?.missing) {
    return (
      <section className="g-screen g-ticket-page" data-phone={phone || undefined}>
        <Head {...props} title="" />
        <div className="g-ticket-body"><EmptyState title={page.missing} /></div>
      </section>
    )
  }

  const entries: MenuEntry[] = []
  if (page) {
    const { menu } = words
    if (page.worktree) entries.push({ id: 'worktree', label: menu.worktree, icon: 'workflow' })
    if (review?.files) entries.push({ id: 'files', label: menu.files, icon: 'file-text' })
    if (!runner) entries.push({ id: 'runs', label: menu.runs, icon: 'route' })
    entries.push({ id: 'copy', label: menu.copy, icon: 'link' })
    if (agent && page.control) {
      entries.push({ separator: true, id: 'line' }, { id: 'rename', label: menu.rename, icon: 'pencil' }, { id: 'close', label: menu.close, icon: 'x', danger: true })
    }
  }
  // The terminal takes the keyboard, so its tab names the agent it opened on: another one starting or stopping can't
  // put a different terminal under what is being typed.
  const openTab = (id: string): void => {
    if (id === 'terminal' && terminal) props.onTerminal(terminal)
    else onTab(id === 'activity' ? null : id)
  }
  const choose = (id: string): void => {
    if (id === 'rename' || id === 'close') return agent && setDialog({ what: id, agent })
    if (page) void props.onMenu(id as MenuAction, page).then(done => { if (id === 'copy') setCopied(n => (done ? n + 1 : 0)) })
  }
  return (
    <section className="g-screen g-ticket-page" data-phone={phone || undefined} data-tab={tab} aria-labelledby="g-ticket-key" aria-busy={!page || undefined}>
      <Head {...props} title={page?.key ?? ''}>
        {copied > 0 && <span key={copied} className="g-copied" role="status">{words.copied}</span>}
        {running && view.working && page?.control && <Button variant="ghost" title={words.stopTip} onClick={() => void stop()}>{words.stop}</Button>}
        {entries.length > 0 && <Menu trigger={<IconButton icon="ellipsis" label={words.more} />} entries={entries} onSelect={choose} />}
      </Head>
      {!page ? <Skeleton rows={6} label={words.loading} /> : <>
        <h2 className="g-ticket-title">{page.title}</h2>
        <Minutes><StateLine page={page} agent={agent} age={props.age} /></Minutes>
        {notStopped && notStopped.terminal === terminal && view.working && <p className="g-not-sent" role="alert">{notStopped.words}</p>}
        <div className="g-ticket-tabs"><Tabs label={words.tabs} items={tabs} value={lit === 'changes' ? 'changes' : tab} onChange={openTab} /></div>
        <div className="g-ticket-body" role="tabpanel" aria-label={tabs.find(each => each.id === lit)?.label ?? tabs[0]?.label}>
          {tab === 'activity' && (
            <div className="g-ticket-split" data-wide={wide || undefined}>
              {wide && <Brief page={page} words={words} />}
              <div className="g-ticket-activity">
                <Activity key={terminal ?? ''} ticket={ticket} topic={topic} terminal={terminal} view={view} words={words} thread={props.thread} age={props.age}
                  notTaken={props.notTaken} onPrimary={props.onPrimary} onAsks={props.onAsks} onReply={props.onReply} places={page.tabs} onTab={onTab} onTerminal={props.onTerminal} />
                {agent?.stopped && <Stopped agent={agent} />}
                {page.control && <TicketComposer ticket={ticket} runner={runner} page={page} agent={running ? agent : undefined} words={words} />}
              </div>
            </div>
          )}
          {tab === 'brief' && <Brief page={page} words={words} />}
          {tab === 'terminal' && (running ? props.terminal(agent, page)
            : agent ? <Stopped agent={agent} /> : page.start ? <StartAgent ticket={ticket} start={page.start} line={words.terminal.none} /> : <EmptyState title={words.terminal.none} />)}
          {(tab === 'changes' || tab === 'files') && props.changes(page, tab === 'files')}
        </div>
        {dialog && <TerminalDialog key={dialog.what} what={dialog.what} agent={dialog.agent} words={words} onClose={() => setDialog(null)} />}
      </>}
    </section>
  )
}

/// The head: on a desktop the Board, then the ticket's key; on a phone Back
/// and the key, in the top bar's place.
function Head(props: Pick<TicketProps, 'crumb' | 'back' | 'phone'> & { title: string; children?: ReactNode }): ReactNode {
  const { crumb, back, phone } = props
  return (
    <header className="g-head g-ticket-head" data-drag>
      {phone ? <IconButton icon="arrow-left" label={back.label} onClick={back.go} /> : (
        <>
          <a className="g-crumb" href={crumb.href} onClick={event => {
            if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
            event.preventDefault()
            crumb.go()
          }}>{crumb.label}</a>
          {props.title && <span className="g-crumb-sep" aria-hidden>/</span>}
        </>
      )}
      <h1 id="g-ticket-key">{props.title}</h1>
      <div className="g-ticket-actions">{props.children}</div>
    </header>
  )
}

/// Where the ticket is: the agent's own line while one builds it, else the
/// board's; which agent; the branch; and since when.
function StateLine({ page, agent, age }: { page: Entity<'page'>; agent?: Entity<'agent'>; age(ms: number): string }): ReactNode {
  const glyph = useSelector(useMemo(() => glyphOf(agent?.id ?? ''), [agent?.id]))
  const own = page.live && agent && glyph
  const state = own ? (glyph === agent.glyph ? agent.doing : agent.calmDoing ?? agent.doing) ?? page.state : page.state
  return (
    <p className="g-ticket-meta">
      <span className="g-ticket-state">
        <StatusGlyph status={own ? glyph : page.glyph} progress={own ? agent.progress : undefined} label={state} tip={false} />{state}
      </span>
      {agent && <span>{agent.harness ?? agent.label}</span>}
      {page.branch && <span className="g-ticket-branch">{page.branch}</span>}
      {page.since && <Since since={page.since} age={age} />}
    </p>
  )
}

function Since({ since, age }: { since: NonNullable<Entity<'page'>['since']>; age(ms: number): string }): ReactNode {
  const old = useAge(age, since.at)
  // The core's word for under a minute has no number in it, and no place in "… ago".
  return <span>{/^\d/.test(old) ? fill(since.ago, { age: old }) : since.now}</span>
}

function Brief({ page, words }: { page: Entity<'page'>; words: TicketWords }): ReactNode {
  return (
    <div className="g-brief" tabIndex={0} role="region" aria-label={page.tabs.find(tab => tab.id === 'brief')?.label}>
      {page.brief.map(section => (
        <section key={section.id}>
          <h3>{section.title}</h3>
          {section.lines && (section.lines.length === 1
            ? <p data-quiet={section.quiet || undefined}>{section.lines[0]}</p>
            : <ul>{section.lines.map((line, i) => <li key={i}>{line}</li>)}</ul>)}
          {section.criteria && (
            <ul>
              {section.criteria.map((each, i) => (
                <li key={i} data-met={each.met || undefined}>
                  {each.text}<span className="g-said">{each.met ? words.done : words.open}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  )
}

/// No agent on the ticket: why its terminal isn't here, and Start agent with the one picked (ov-2033). It opens in the
/// ticket's worktree, or in one the core makes and names for the ticket.
function StartAgent({ ticket, start, line }: { ticket: string; start: NonNullable<Entity<'page'>['start']>; line: string }): ReactNode {
  const { actions } = useGlacier()
  const launch = useSelector(useMemo(() => launchOf(ticket), [ticket]))
  const [picked, pick] = useState<string | null>(null)
  // With none to pick, the first still names itself: a value no option has draws an empty box.
  const agent = picked ?? (start.agents.find(each => !each.unavailable) ?? start.agents[0])?.id ?? ''
  const off = !!start.refused || !!launch?.sending
  return (
    <div className="g-seat g-ticket-stopped">
      <p role="status">{line}</p>
      <div className="g-seat-actions">
        <Button disabled={off} loading={launch?.sending} onClick={() => void actions.startAgent(ticket, agent)}>{start.label}</Button>
        <select aria-label={start.agent} value={agent} disabled={off} onChange={event => pick(event.target.value)}>
          {start.agents.map(each => <option key={each.id} value={each.id} disabled={each.unavailable}>{each.label}</option>)}
        </select>
      </div>
      {start.refused && <p className="g-seat-why">{start.refused}</p>}
      {launch?.failed && <p className="g-seat-why" role="alert">{launch.failed}</p>}
    </div>
  )
}

/// An agent that stopped: its state, and the one action that brings it back.
function Stopped({ agent }: { agent: Entity<'agent'> }): ReactNode {
  const { actions } = useGlacier()
  const launch = useSelector(useMemo(() => launchOf(agent.terminal), [agent.terminal]))
  const restart = agent.stopped?.restart
  return (
    <div className="g-seat g-ticket-stopped">
      <p role="status">{agent.label} · {agent.stopped?.state}</p>
      {restart && <div className="g-seat-actions">
        <Button aria-label={restart.name} disabled={!!restart.refused} loading={launch?.sending} onClick={() => void actions.restart(agent.terminal)}>{restart.label}</Button>
      </div>}
      {restart?.refused && <p className="g-seat-why">{restart.refused}</p>}
      {launch?.failed && <p className="g-seat-why" role="alert">{launch.failed}</p>}
    </div>
  )
}

/// One line: a message to the agent, or a note on the ticket when none runs.
function TicketComposer(props: { ticket: string; runner: string; page: Entity<'page'>; agent?: Entity<'agent'>; words: TicketWords }): ReactNode {
  const { ticket, runner, page, agent, words } = props
  const { actions } = useGlacier()
  const to = agent?.terminal
  const compose = useCompose(`ticket:${ticket}`, useCallback(
    (text: string, pasted: readonly string[]) => (to ? actions.say(to, text, pasted) : actions.note(ticket, runner, text)),
    [actions, to, ticket, runner]))
  return <>
    <Composer compose={compose} className="g-ticket-composer" sendLabel={words.send} label={fill(to ? words.message : words.note, { key: page.key })} />
    {compose.draft.notSent && <NotSent compose={compose} said={to ? words.notSent : words.notAdded} retry={words.retry} />}
  </>
}

export function TerminalDialog(props: { what: 'rename' | 'close'; agent: Entity<'agent'>; words: TicketWords; onClose(): void }): ReactNode {
  const { what, agent, words, onClose } = props
  const { actions } = useGlacier()
  const [name, setName] = useState(agent.label)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const there = useRef(true)
  useEffect(() => { there.current = true; return () => { there.current = false } }, [])
  const submit = async (): Promise<void> => {
    setBusy(true)
    setFailed(null)
    const why = await actions.terminal(what === 'rename' ? { action: 'rename', terminal: agent.terminal, name: name.trim() } : { action: 'close', terminal: agent.terminal })
    if (!there.current) return
    setBusy(false)
    if (why === null) onClose()
    else setFailed(why)
  }
  return (
    <Dialog open title={words[what].title} primary={words[what].save} busy={busy} disabled={what === 'rename' && !name.trim()} onClose={onClose} onSubmit={() => void submit()}>
      {what === 'rename'
        ? <Field label={words.rename.field} value={name} error={failed ?? undefined} onChange={event => setName(event.currentTarget.value)} autoFocus />
        : <><p>{words.close.body}</p>{failed && <p className="g-seat-why" role="alert">{failed}</p>}</>}
    </Dialog>
  )
}
