/// One terminal's page (ov-1760; ov-1751 §5): where an agent with no ticket, the
/// orchestrator's raw terminal and a plain shell are read, in place of the
/// Terminals page. A head (the crumb, Stop, ⋯), then an agent's Activity and
/// Terminal tabs; the orchestrator and a shell have only the terminal (the
/// orchestrator's thread is the pane).
///
/// What the terminal is and may be asked to do is the core's (`work_view`),
/// handed in by the app: its name, its state, whether it can be attached, and
/// what may be done to it and the words of Recover. The terminal itself is the caller's
/// to draw (`terminal`), made when its tab opens.
///
/// The ⋯ menu and the Rename and Close dialogs are worded as the ticket page's
/// (`words`): one name for one action. The core's `rename` and `close` say
/// whether each may be done, and `close.prompt` what closing this one ends.

import { useEffect, useMemo, useState, type ReactNode } from 'react'

import { Button, Dialog, EmptyState, Field, IconButton, Menu, Skeleton, Tabs, type MenuEntry } from '../../ui'
import { type TicketWords } from '@farcooler/glacier-core/select/ticket'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { refusedOf, rowsView, sameThread } from '@farcooler/glacier-core/select/thread'
import { Composer, NotSent } from './Composer'
import { useCompose } from '@farcooler/glacier-core/select/compose'
import { Thread } from './Thread'

export interface TerminalShown {
  id: string
  title: string
  state: string
  /// "View only", when this browser may only look.
  access: string
  /// An agent, and whether it is the orchestrator.
  agent: boolean
  orchestrator: boolean
  /// Whether its screen can be attached.
  attach: boolean
  /// Why it can't be, or "".
  notice: string
  rename: { label: string } | null
  close: { label: string; prompt: string } | null
  recover: { label: string; confirm?: string; disabled?: string | null; loud: boolean
    /// A running orchestrator's restart interrupts it: it sits in the ⋯ menu (ov-1751 §5), not in a card.
    menu?: boolean } | null
}

export interface TerminalPageProps {
  term: TerminalShown
  tab: 'activity' | 'terminal'
  onTab(tab: 'activity' | 'terminal'): void
  words: TicketWords
  thread?: ThreadWords
  crumb: { label: string; go(): void }
  back: { label: string; go(): void }
  phone?: boolean
  age(ms: number): string
  /// Why Stop failed, as a sentence.
  notStopped?(word: string): string
  /// A command asked for from the keyboard: a new `n` asks again.
  asked?: { what: 'rename' | 'close' | 'recover'; n: number }
  /// Each resolves why it wasn't done, or null.
  onRename(name: string): Promise<string | null>
  onClose(): Promise<string | null>
  onRecover(): Promise<string | null>
  /// The page holds the window's filled button (a message to send), so the pane's asks step back.
  onPrimary?(held: boolean): void
  terminal(): ReactNode
}

export function TerminalPage(props: TerminalPageProps): ReactNode {
  const { term, words, phone, crumb, back, asked } = props
  const chat = term.agent && !term.orchestrator && term.attach
  const tab = chat ? props.tab : 'terminal'
  const [dialog, setDialog] = useState<'rename' | 'close' | 'recover' | null>(null)
  /// Why the last Recover wasn't done: one that asks first says it in its dialog.
  const [notRecovered, setNotRecovered] = useState('')
  const recover = (): void => {
    if (!term.recover || term.recover.disabled) return
    if (term.recover.confirm) return setDialog('recover')
    setNotRecovered('')
    void props.onRecover().then(why => setNotRecovered(why ?? ''))
  }
  useEffect(() => {
    if (!asked) return
    if (asked.what === 'recover') recover()
    else if (term[asked.what]) setDialog(asked.what)
    // Only a new press asks.
  }, [asked?.n])
  const entries: MenuEntry[] = []
  if (term.rename) entries.push({ id: 'rename', label: words.menu.rename, icon: 'pencil' })
  if (term.recover?.menu) entries.push({ id: 'recover', label: term.recover.label, icon: 'rotate-ccw', disabled: !!term.recover.disabled })
  if (term.close) entries.push({ id: 'close', label: words.menu.close, icon: 'x', danger: true })
  const [working, setWorking] = useState<{ stop(): void } | null>(null)
  return (
    <section className="g-screen g-ticket-page" data-phone={phone || undefined} data-tab={tab} data-terminal={term.id} aria-labelledby="g-terminal-name">
      <header className="g-head g-ticket-head" data-drag>
        <HeadStart title={term.title} crumb={crumb} back={back} phone={phone} />
        <div className="g-ticket-actions">
          {working && <Button variant="ghost" title={words.stopTip} onClick={working.stop}>{words.stop}</Button>}
          {entries.length > 0 && <Menu trigger={<IconButton icon="ellipsis" label={words.more} />} entries={entries} onSelect={id => (id === 'recover' ? recover() : setDialog(id as 'rename' | 'close'))} />}
        </div>
      </header>
      <p className="g-ticket-meta">
        <span className="g-ticket-state">{term.state}</span>
        {term.access && <span>{term.access}</span>}
      </p>
      {term.notice && <p className="g-term-note" role="status">{term.notice}</p>}
      {term.recover?.menu && (notRecovered || (term.recover.disabled && term.recover.disabled !== term.notice)) && <p className="g-term-note" role={notRecovered ? 'alert' : 'status'}>{notRecovered || term.recover.disabled}</p>}
      {term.recover && !term.recover.menu && <div className="g-seat g-ticket-stopped">
        <div className="g-seat-actions">
          <Button id="terminal-recover" variant={term.recover.loud ? 'primary' : 'secondary'} disabled={!!term.recover.disabled} onClick={recover}>{term.recover.label}</Button>
        </div>
        {term.recover.disabled && term.recover.disabled !== term.notice && <p className="g-seat-why">{term.recover.disabled}</p>}
        {notRecovered && <p className="g-seat-why" role="alert">{notRecovered}</p>}
      </div>}
      {chat && <div className="g-ticket-tabs">
        <Tabs label={words.terminalPage.tabs} items={[{ id: 'activity', label: words.terminalPage.activity }, { id: 'terminal', label: words.terminalPage.terminal }]}
          value={tab} onChange={id => props.onTab(id as 'activity' | 'terminal')} />
      </div>}
      <div className="g-ticket-body" role="tabpanel">
        {tab === 'activity'
          ? <TerminalActivity key={term.id} {...props} onWorking={setWorking} />
          : term.attach && props.terminal()}
      </div>
      {dialog === 'rename' && term.rename && <RenameDialog term={term} words={words} onRename={props.onRename} onClose={() => setDialog(null)} />}
      {dialog === 'close' && term.close && <ConfirmDialog title={words.close.title} primary={words.close.save} body={term.close.prompt} onConfirm={props.onClose} onClose={() => setDialog(null)} />}
      {dialog === 'recover' && term.recover?.confirm && <ConfirmDialog title={term.recover.label} body={term.recover.confirm}
        onConfirm={props.onRecover} onClose={() => setDialog(null)} />}
    </section>
  )
}

/// The way back and the name, at the start of the head.
function HeadStart({ title, crumb, back, phone }: Pick<TerminalPageProps, 'crumb' | 'back' | 'phone'> & { title: string }): ReactNode {
  return <>
    {phone ? <IconButton icon="arrow-left" label={back.label} onClick={back.go} /> : <>
      <button type="button" className="g-crumb" onClick={crumb.go}>{crumb.label}</button>
      <span className="g-crumb-sep" aria-hidden>/</span>
    </>}
    <h1 id="g-terminal-name">{title}</h1>
  </>
}

/// The page of a terminal the runner no longer has: the head, which leads back, and the sentence.
export function TerminalGone({ title, words, ...head }: Pick<TerminalPageProps, 'crumb' | 'back' | 'phone'> & { title: string; words: string }): ReactNode {
  return (
    <section className="g-screen g-ticket-page" data-phone={head.phone || undefined} aria-labelledby="g-terminal-name">
      <header className="g-head g-ticket-head" data-drag>
        <HeadStart title={title} {...head} />
      </header>
      <p className="g-term-note" role="status">{words}</p>
    </section>
  )
}

/// The agent's rows and a message to it, as its ticket's Activity has them when it has a ticket.
function TerminalActivity(props: TerminalPageProps & { onWorking(working: { stop(): void } | null): void }): ReactNode {
  const { term, words, thread, onWorking } = props
  const { actions } = useGlacier()
  useTopic(useMemo(() => ({ kind: 'thread', terminal: term.id }) as const, [term.id]))
  const view = useMemo(() => rowsView(term.id), [term.id])
  const { working, doing, empty } = useSelector(view, sameThread)
  const live = useSelector(state => state.topics[`thread:${term.id}`]?.status === 'live')
  const compose = useCompose(`terminal:${term.id}`, (text, pasted, files, unheard, waiting, over) => actions.say(term.id, text, pasted, files, unheard, waiting, over), term.id)
  const said = refusedOf(compose.draft, words.refused, words.notSent)
  const [failed, setFailed] = useState('')
  const sending = !!compose.draft.text.trim() || !!compose.draft.files?.length
  const { onPrimary } = props
  useEffect(() => {
    onPrimary?.(sending)
    return () => onPrimary?.(false)
  }, [sending])
  useEffect(() => {
    onWorking(working ? { stop: () => void actions.stop(term.id).then(word => setFailed(word === null ? '' : props.notStopped?.(word) ?? '')) } : null)
    return () => onWorking(null)
  }, [working, term.id])
  return (
    <div className="g-ticket-activity" onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }} onDrop={event => {
      // Files dropped anywhere on the page go with the next message, as on the orchestrator's pane.
      if (!event.dataTransfer.files.length) return
      event.preventDefault()
      void actions.attach(compose.draftKey, [...event.dataTransfer.files])
    }}>
      <div className="g-activity-list">
        {empty && !doing && (live ? <EmptyState title={words.terminalPage.emptyTitle}>{words.terminalPage.empty}</EmptyState> : <Skeleton rows={6} label={words.terminalPage.loading} />)}
        <Thread terminal={term.id} view={view} label={words.terminalPage.log} words={thread} age={props.age} />
      </div>
      {doing && <p className="g-doing" role="status">{doing}…</p>}
      <Composer compose={compose} className="g-ticket-composer" sendLabel={words.send} label={words.terminalPage.message} files={thread} />
      {said && (thread ? <NotSent compose={compose} said={said} words={thread} /> : <p className="g-not-sent" role="alert">{said}</p>)}
      {failed && <p className="g-not-sent" role="alert">{failed}</p>}
    </div>
  )
}

function RenameDialog(props: { term: TerminalShown; words: TicketWords; onRename(name: string): Promise<string | null>; onClose(): void }): ReactNode {
  const { term, words } = props
  const [name, setName] = useState(term.title)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const submit = async (): Promise<void> => {
    setBusy(true)
    const why = await props.onRename(name.trim())
    setBusy(false)
    if (why === null) props.onClose()
    else setFailed(why)
  }
  return (
    <Dialog open title={words.rename.title} primary={words.rename.save} busy={busy} disabled={!name.trim()} onClose={props.onClose} onSubmit={() => void submit()}>
      <Field label={words.rename.field} value={name} error={failed ?? undefined} onChange={event => setName(event.currentTarget.value)} autoFocus />
    </Dialog>
  )
}

function ConfirmDialog(props: { title: string; primary?: string; body: string; onConfirm(): Promise<string | null>; onClose(): void }): ReactNode {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const submit = async (): Promise<void> => {
    setBusy(true)
    const why = await props.onConfirm()
    setBusy(false)
    if (why === null) props.onClose()
    else setFailed(why)
  }
  return (
    <Dialog open title={props.title} primary={props.primary ?? props.title} busy={busy} onClose={props.onClose} onSubmit={() => void submit()}>
      <p>{props.body}</p>
      {failed && <p className="g-seat-why" role="alert">{failed}</p>}
    </Dialog>
  )
}
