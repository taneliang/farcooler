/// Landings (ov-1759; ov-1751 §3, landings.html): the gate and how far it is,
/// what waits, what failed and why, then what reached main, day by day. It
/// takes the place of the Plan's landing cards and the Engine's landing
/// groups.
///
/// - The gate's landing is the page's one filled card, with its steps.
/// - A row opens in place to its commits, each of which leads to its ticket's
///   changes. Retry is on a failed row; the rare repairs are in a row's ⋯
///   menu, read from the runner when it opens, and each asks before it acts.
/// - The topic holds the newest page and hears every change as it happens, and
///   older days are read as the list nears its end (glacier-landings-link.ts).
///   Each row selects its own landing, so a change draws that row and no
///   other.
/// - The keyboard: J / K (and the arrows) through every row, Enter opens and
///   closes it, Tab goes to the active row's own buttons.
///
/// Every word is the core's (R-112).

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

import { Button, Dialog, EmptyState, IconButton, Menu, Skeleton, StatusGlyph, type MenuEntry } from '../../ui'
import { VirtualList } from '../components/list/VirtualList'
import type { Entity, Repair } from '@farcooler/glacier-core/protocol/messages'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { rowHeight } from '@farcooler/glacier-core/select/layout'
import { useTouch } from '@farcooler/screens/touch'
import { landingRowOf, landingsView, openedOf, repairingOf, sameLandings, type LandingLine } from '@farcooler/glacier-core/select/landings'

/// The page's own words, from the core (`glacierLandingsWords`).
export interface LandingsWords {
  label: string
  loading: string
  empty: string
  steps: string
  retry: string
  retryHint: string
  /// The ⋯ button, and what its menu says while it looks, when there is nothing, and when it couldn't.
  menu: string
  looking: string
  nothing: string
  unread: string
  openChanges: string
  /// The way out of a repair's question, and what is said when the runner never answered one.
  keep: string
  unconfirmed: string
}

type Landing = Entity<'landingRow'>
type Commit = Landing['commits'][number]

export interface LandingsProps {
  workspace: string
  /// The screen's name, in the core's words.
  title: string
  words: LandingsWords
  /// Open a landed ticket's changes.
  onChanges(commit: Commit): void
  /// The age of a timestamp, as the gate card shows it.
  age(ms: number): string
  /// The page is a phone's width: 48 px rows, without the id.
  narrow?: boolean
}

/// What every row is given: the same object for as long as the page's props are.
interface Shared {
  words: LandingsWords
  age(ms: number): string
  onChanges(commit: Commit): void
  onToggle(id: string): void
  /// Ask about `repair` before it is sent.
  onRepair(landing: Landing, repair: Repair): void
}

export function Landings(props: LandingsProps): ReactNode {
  const { workspace, words, age, onChanges } = props
  const { actions, store, sync } = useGlacier()
  const touch = useTouch()
  useTopic({ kind: 'landings', workspace })
  const topicKey = `landings:${workspace}`
  const view = useSelector(useMemo(() => landingsView(workspace), [workspace]), sameLandings)
  const { lines, heads, last } = view
  const activeKey = useSelector(state => state.ui.active.landings ?? null)
  const next = useSelector(state => (state.topics[topicKey]?.status === 'live' ? state.topics[topicKey].more : null))
  const [asked, setAsked] = useState<{ landing: Landing; repair: Repair } | null>(null)
  const toggle = useCallback((id: string) => {
    actions.activate('landings', `landing:${id}`)
    actions.open(id, !openedOf(id)(store.read()))
  }, [actions, store])
  // The keyboard's row is in view when the page opens and when it was chosen elsewhere (the thread's line for a
  // landing). The list always draws it, so it is there to scroll to.
  const shown = lines.length > 0
  useEffect(() => {
    const at = activeKey === null ? -1 : lines.indexOf(activeKey as LandingLine)
    if (at >= 0) document.getElementById(`g-landings-${at}`)?.scrollIntoView({ block: 'nearest' })
    // Not when the rows move: that would take the page from where it is being read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, shown])
  const shared = useMemo<Shared>(() => ({
    words, age, onChanges, onToggle: toggle, onRepair: (landing, repair) => setAsked({ landing, repair }),
  }), [words, age, onChanges, toggle])
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    if (!line.startsWith('head:')) return <LandingRow id={idOf(line)} active={active} shared={shared} />
    const head = heads[idOf(line)]
    return <GroupHead id={idOf(line)} title={head.title} count={next !== null && idOf(line) === last ? null : head.count} />
  }, [lines, heads, last, next, shared])
  const more = useCallback(() => {
    // A page that fails is asked for again on the next scroll.
    void sync.older({ kind: 'landings', workspace }).catch(() => {})
  }, [sync, workspace])
  return (
    <section className="g-screen g-landings" data-phone={props.narrow || undefined} aria-labelledby="g-landings-title">
      <header className="g-head g-board-head" data-drag><h1 id="g-landings-title">{props.title}</h1></header>
      <Body topicKey={topicKey} empty={!lines.length} more={next !== null} words={words}>
        <Minutes>
          <VirtualList
            label={words.label}
            idPrefix="g-landings"
            entry
            count={lines.length}
            keyOf={keyOf}
            row={row}
            estimate={rowHeight(!!props.narrow, touch)}
            activeKey={activeKey}
            onActive={key => actions.activate('landings', key)}
            onOpen={i => { if (!lines[i].startsWith('head:')) toggle(idOf(lines[i])) }}
            onNearEnd={more}
            nextPage={next}
          />
        </Minutes>
      </Body>
      {asked && <RepairQuestion key={`${asked.landing.id} ${asked.repair.label}`} workspace={workspace} {...asked} words={words} onClose={() => setAsked(null)} />}
    </section>
  )
}

const idOf = (line: LandingLine): string => line.slice(line.indexOf(':') + 1)

/// The list's box, busy until the topic is live, with the loading rows or the empty note over the list while it has
/// none. Its own component so that the topic going live doesn't draw the list (as the Board's, ov-1834).
function Body(props: { topicKey: string; empty: boolean; more: boolean; words: LandingsWords; children: ReactNode }): ReactNode {
  const live = useSelector(state => state.topics[props.topicKey]?.status === 'live')
  const note = !props.empty ? null : live && !props.more ? <EmptyState title={props.words.empty} /> : <Skeleton rows={8} label={props.words.loading} />
  return <div className="g-body" aria-busy={!live}>{note}{props.children}</div>
}

const GroupHead = memo(function GroupHead(props: { id: string; title: string; count: number | null }): ReactNode {
  return (
    <div className="g-landings-head" data-group={props.id} role="presentation">
      <span>{props.title}</span>
      {props.count !== null && <span className="g-group-count">{props.count}</span>}
    </div>
  )
})

/// One landing: the gate's card, or a row, opened or not. It renders when its own landing, its opening or its last
/// repair changes, and at no other time.
const LandingRow = memo(function LandingRow({ id, active, shared }: { id: string; active: boolean; shared: Shared }): ReactNode {
  const { words } = shared
  const landing = useSelector(useMemo(() => landingRowOf(id), [id]))
  const opened = useSelector(useMemo(() => openedOf(id), [id]))
  const repairing = useSelector(useMemo(() => repairingOf(id), [id]))
  const { actions } = useGlacier()
  if (!landing) return null
  const { steps, commits, note } = landing
  const at = { workspace: landing.workspace, landing: id }
  // The row's own buttons are stops only on the keyboard's row: the list is one stop.
  const stop = active ? 0 : -1
  return (
    <div className="g-landing-row" data-landing={landing.key} data-gate={steps ? true : undefined} data-opened={opened || undefined} data-active={active || undefined}>
      <div className="g-landing-top">
        <button type="button" className="g-landing-line" tabIndex={-1} aria-expanded={opened} onClick={() => shared.onToggle(id)}>
          <StatusGlyph status={landing.glyph} progress={landing.progress} label={landing.detail} />
          <span className="g-key">{landing.key}</span>
          <span className="g-title" title={landing.title}>{landing.title}</span>
          {landing.meta && <span className="g-landing-meta">{landing.meta}</span>}
          {landing.rounds && <span className="g-landing-meta g-landing-rounds">{landing.rounds}</span>}
          {note && !steps && !landing.time && !opened && <span className="g-landing-note" title={note}>{note}</span>}
          {steps ? <Age since={landing.since} age={shared.age} /> : landing.time && <span className="g-landing-time">{landing.time}</span>}
        </button>
        {landing.retry && (
          <Button variant="ghost" icon="rotate-ccw" className="g-landing-retry" title={words.retryHint} tabIndex={stop} loading={repairing?.sending}
            onClick={() => void actions.repair(at, null, words.unconfirmed)}>{words.retry}</Button>
        )}
        {landing.repairs && <Repairs landing={landing} stop={stop} shared={shared} />}
      </div>
      {steps && (
        <ol className="g-gate-steps" aria-label={words.steps}>
          {steps.map((step, i) => (
            <li key={i} data-now={step.now || undefined} aria-current={step.now ? 'step' : undefined}>
              <StatusGlyph status={step.glyph} progress={step.glyph === 'run' ? 0.5 : undefined} tip={false} />{step.title}
            </li>
          ))}
        </ol>
      )}
      {note && (steps || opened) && <p className="g-landing-said">{note}</p>}
      {repairing?.said && (
        <p className="g-landing-said" data-failed={!repairing.ok || undefined} role="status">{repairing.said}{repairing.detail && <span> {repairing.detail}</span>}</p>
      )}
      {opened && (
        <div className="g-commits">
          {commits.map(commit => (
            <button type="button" className="g-commit" key={commit.task} tabIndex={stop} title={words.openChanges} onClick={() => shared.onChanges(commit)}>
              <code>{commit.sha}</code>
              <span className="g-commit-title">{commits.length > 1 ? `${commit.key} ${commit.title}` : commit.title}</span>
              {commits.length > 1 && commit.rounds && <span className="g-landing-meta g-landing-rounds">{commit.rounds}</span>}
            </button>
          ))}
          {commits.length === 1 && <div className="g-landing-acts"><Button tabIndex={stop} onClick={() => shared.onChanges(commits[0])}>{words.openChanges}</Button></div>}
        </div>
      )}
    </div>
  )
})

/// How long the gate has been at its step, on the beat of the `Minutes` around the list.
function Age(props: { since: number; age(ms: number): string }): ReactNode {
  return <span className="g-landing-time">{useAge(props.age, props.since)}</span>
}

/// A row's ⋯ menu. What it offers is asked each time it opens, and dropped as it closes.
function Repairs({ landing, stop, shared }: { landing: Landing; stop: 0 | -1; shared: Shared }): ReactNode {
  const { words } = shared
  const { actions } = useGlacier()
  const [offers, setOffers] = useState<readonly Repair[] | null | 'looking'>('looking')
  const entries: MenuEntry[] = offers === 'looking' ? [{ id: 'looking', label: words.looking, loading: true }]
    : offers === null ? [{ id: 'unread', label: words.unread, disabled: true }]
      : !offers.length ? [{ id: 'nothing', label: words.nothing, disabled: true }]
        : offers.flatMap((offer, i): MenuEntry[] => [
          ...(offer.destructive && i > 0 && !offers[i - 1].destructive ? [{ separator: true as const, id: 'destructive' }] : []),
          { id: String(i), label: offer.label, danger: offer.destructive },
        ])
  return <Menu
    trigger={<IconButton icon="ellipsis" label={words.menu} className="g-landing-menu" tabIndex={stop} />}
    entries={entries}
    onOpenChange={open => {
      setOffers('looking')
      if (open) void actions.repairs({ workspace: landing.workspace, landing: landing.id }, landing.glyph === 'fail').then(setOffers)
    }}
    onSelect={entry => {
      const offer = Array.isArray(offers) ? (offers as readonly Repair[])[Number(entry)] : undefined
      if (offer) shared.onRepair(landing, offer)
    }}
  />
}

/// What a repair does, before it is sent, and the reason it records where it asks for one.
export function RepairQuestion({ workspace, landing, repair, words, onClose }: {
  workspace: string; landing: Landing; repair: Repair; words: LandingsWords; onClose(): void
}): ReactNode {
  const { actions } = useGlacier()
  const [reason, setReason] = useState('')
  const asks = repair.reasonLabel !== null
  return (
    <Dialog title={repair.label} open onClose={onClose} primary={repair.label} dismiss={words.keep} destructive={repair.destructive} disabled={asks && !reason.trim()}
      onSubmit={() => {
        // What came of it is said on the landing's row.
        void actions.repair({ workspace, landing: landing.id }, repair, words.unconfirmed, asks ? reason.trim() : undefined)
        onClose()
      }}>
      <p className="g-repair-what"><span className="g-key">{landing.key}</span> {landing.title}</p>
      <p>{repair.confirm}</p>
      {asks && (
        <label className="g-repair-reason">{repair.reasonLabel}
          <textarea value={reason} onChange={event => setReason(event.target.value)} />
        </label>
      )}
    </Dialog>
  )
}
