/// What happened on a ticket (ov-1757): one virtualized list, anchored at its
/// newest line and paged back from there. The agent's prose, one line per
/// tool call, the ticket's notes among them, then each question open on it as
/// its card, and the faint last line saying what the agent is on now.
///
/// A call's line opens to what it answered; a failed one shows it unasked.
/// Each line selects its own entity, so a row growing redraws that row.

import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'

import { EmptyState, Icon, StatusGlyph } from '../../ui'
import type { ThreadWords } from '../components/composer/words'
import { VirtualList } from '../components/list/VirtualList'
import type { TicketWords } from '../components/ticket-words'
import type { Entity, Topic } from '@farcooler/glacier-core/protocol/messages'
import { rowOf } from '@farcooler/glacier-core/select/board'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { noteOf, type ActivityView } from '@farcooler/glacier-core/select/ticket'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import type { Viewing } from './Files'
import { Question, RowBody, View, type Lines } from './Thread'

/// Fewer lines than this may not fill a tall window, and a list that doesn't
/// scroll never asks for more itself.
const FILL_LINES = 40

const none = (): void => {}

/// What a call answered, when it said anything.
const answerOf = (row: Entity<'row'>): string | undefined => row.detail?.result?.trim() ? row.detail.result : undefined

export function Activity(props: {
  ticket: string
  topic: Topic
  terminal: string | null
  view: ActivityView
  words: TicketWords
  thread?: ThreadWords
  age(ms: number): string
  notTaken?(refusal: Refusal): string
  onPrimary?(held: boolean): void
  onAsks?(shown: boolean): void
  onReply?(need: Entity<'need'>): void
  /// The page's tabs: a question's answer that only opens one is drawn when it is there.
  places: Entity<'page'>['tabs']
  onTab(tab: string | null): void
  /// A question's Open Terminal: the terminal that asked, which needn't be the one on show.
  onTerminal(terminal: string): void
}): ReactNode {
  const { ticket, topic, terminal, view, words, onAsks, onTab, onTerminal, places } = props
  const { actions, store, sync } = useGlacier()
  const { lines, older } = view
  const list = `ticket:${ticket}`
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  // Calls opened or closed by hand: the rest show what they answered only when they failed.
  const [opened, setOpened] = useState<Readonly<Record<string, boolean>>>({})
  const isOpen = useCallback((row: Entity<'row'>) => !!answerOf(row) && (opened[row.id] ?? row.state === 'fail'), [opened])
  const toggle = useCallback((id: string) => {
    const row = rowOf(id)(store.read())
    if (row && answerOf(row)) setOpened(was => ({ ...was, [id]: !(was[id] ?? row.state === 'fail') }))
  }, [store])
  const [viewing, setViewing] = useState<Viewing | null>(null)
  useEffect(() => {
    onAsks?.(true)
    return () => onAsks?.(false)
  }, [onAsks])

  const page = useCallback((): void => {
    if (!older) return
    const from: Topic | null = older === 'notes' ? topic : terminal ? { kind: 'thread', terminal } : null
    // A page that fails is asked for again on the next scroll.
    if (from) void sync.older(from).catch(none)
  }, [older, topic, terminal, sync])
  useEffect(() => { if (lines.length < FILL_LINES) page() }, [lines.length, page])

  const shared: Lines = useMemo(() => ({
    words: props.thread,
    // Only this ticket's questions are drawn here, so only they can hold the primary.
    openOnNeeds: need => need.task !== ticket,
    pagePrimary: false,
    onPrimary: props.onPrimary ?? none,
    onOpenNeeds: none, onOpenLanding: none, onOpenAgent: none,
    onReply: props.onReply ?? none,
    hasPlace: press => places.some(place => place.id === (press.how === 'changes' ? 'changes' : 'terminal')),
    onPlace: press => { if (press.how === 'open') onTerminal(press.terminal); else onTab('changes') },
    notTaken: props.notTaken ?? (() => ''),
    age: props.age,
  }), [props.thread, ticket, props.onPrimary, props.onReply, onTab, onTerminal, props.notTaken, props.age, places])

  const keyOf = useCallback((i: number) => lines[i], [lines])
  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    if (line.startsWith('note:')) return <Note id={line.slice('note:'.length)} active={active} age={props.age} />
    if (line.startsWith('need:')) return <Question id={line.slice('need:'.length)} active={active} shared={shared} />
    return <Row id={line} active={active} age={props.age} isOpen={isOpen} toggle={toggle} words={words} terminal={terminal} thread={props.thread} onView={setViewing} />
  }, [lines, shared, props.age, isOpen, toggle, words, terminal, props.thread])
  const live = useSelector(state => state.topics[`ticket:${ticket}${topic.kind === 'ticket' && topic.runner ? `@${topic.runner}` : ''}`]?.status === 'live')

  return <>
    <div className="g-activity-list">
      {live && !lines.length && !view.doing && <EmptyState title={words.empty} />}
      <Minutes>
        <VirtualList label={words.activity} idPrefix="g-activity" className="g-thread g-activity" entry count={lines.length} keyOf={keyOf} row={row}
          estimate={32} anchor="bottom" activeKey={activeKey} onActive={key => actions.activate(list, key)} onNearStart={page}
          onOpen={i => toggle(lines[i])} />
      </Minutes>
    </div>
    {view.doing && <p className="g-doing g-activity-doing" role="status">{view.doing}…</p>}
    {viewing && props.thread && <View {...viewing} words={props.thread.files} onClose={() => setViewing(null)} />}
  </>
}

const Row = memo(function Row(props: {
  id: string; active: boolean; age(ms: number): string; isOpen(row: Entity<'row'>): boolean; toggle(id: string): void; words: TicketWords
  terminal: string | null; thread?: ThreadWords; onView(viewing: Viewing): void
}): ReactNode {
  const row = useSelector(useMemo(() => rowOf(props.id), [props.id]))
  if (!row) return null
  if (row.kind !== 'tool') {
    return (
      <div className="g-act-line" data-kind={row.kind} data-active={props.active}>
        <div className="g-act-words"><RowBody row={row} terminal={props.terminal} words={props.thread} active={props.active} onView={props.onView} /></div>
        {row.note && <span className="g-row-note">{row.note}</span>}
      </div>
    )
  }
  const open = props.isOpen(row)
  const answer = answerOf(row)
  const body = <>
    {row.state === 'fail' ? <StatusGlyph status="fail" /> : <Icon of={row.icon ?? 'square-terminal'} />}
    <span className="g-act-tool" title={row.text}>{row.verb && <>{row.verb} </>}{row.verb ? <code>{row.text}</code> : row.text}</span>
    {row.at !== undefined && <Age at={row.at} age={props.age} />}
  </>
  return (
    <div className="g-act-line" data-kind="tool" data-state={row.state} data-active={props.active}>
      {answer
        ? <button type="button" className="g-act" tabIndex={-1} aria-expanded={open} onClick={() => props.toggle(row.id)}>{body}</button>
        : <div className="g-act">{body}</div>}
      {open && <pre className="g-act-out" aria-label={props.words.output}>{answer}</pre>}
    </div>
  )
})

const Note = memo(function Note(props: { id: string; active: boolean; age(ms: number): string }): ReactNode {
  const note = useSelector(useMemo(() => noteOf(props.id), [props.id]))
  if (!note) return null
  return (
    <div className="g-act-line" data-kind="note" data-quiet={note.quiet || undefined} data-active={props.active}>
      <div className="g-act">
        {note.quiet ? <span /> : note.done ? <StatusGlyph status="done" /> : <Icon of="message-square" />}
        <div className="g-act-note">
          <p>{note.text}</p>
          {note.by && <span className="g-act-by">{note.by}</span>}
        </div>
        <Age at={note.at} age={props.age} />
      </div>
    </div>
  )
})

function Age({ at, age }: { at: number; age(ms: number): string }): ReactNode {
  return <span className="g-time">{useAge(age, at)}</span>
}
