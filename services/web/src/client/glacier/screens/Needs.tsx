/// Needs you (ov-1751 §3, ov-1755): everything waiting on the owner, oldest
/// first, answered one after another without opening anything.
///
/// - 36 px rows (48 on a phone, without the id); one item is open inline with
///   its answers, the window's one filled card and one accent button.
/// - J / K move the open item, 1–9 press its answers in order, R writes a
///   reply, Enter opens its ticket. An item with a pull request or thread on
///   GitHub links it in a new tab, after its answers and numbered with them;
///   with no answer of its own (a pull request to review) it is the primary,
///   and Enter opens it where there is no ticket.
/// - The open item is held by its id from the moment it shows, so nothing that
///   arrives moves it: only the person does, or their answer. When it leaves
///   the list without one (another device answered it), nothing is open, so no
///   key answers an item nobody has read; J, K, Enter or a click opens one.
/// - The list takes the keyboard when it first shows and when it comes back
///   after being empty, but not from a field, a dialog or the palette.
/// - The second press of a double-click does nothing when the first one
///   changed which item is open: what is under the pointer now is another
///   item's, which nobody has read.
/// - It reads the `needs` topic, which the runner's `needs_you_changed` moves:
///   only open items, and only the rows that changed reach the store.
/// - An answer drops the item at once (an optimistic layer), opens the next,
///   and clears the asking agent's glyph in the sidebar and the pane's rail;
///   once the runner takes it, that is the truth, with no read of the list.
/// - A refused answer comes back to the list, and the note says why and leads
///   to it. A reply's words are kept until the runner has taken them.
///
/// It reads the store through selectors and draws through VirtualList; it
/// holds no timer and no connection.

import { memo, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'

import { Button, EmptyState, Skeleton, StatusGlyph } from '../../ui'
import { claimFocus, giveFocus } from '../components/list/claim'
import { VirtualList } from '../components/list/VirtualList'
import type { Entity, NeedAnswer } from '@farcooler/glacier-core/protocol/messages'
import { ageIn, answersOf, groupSize, lineNeed, needLines, needOf, nextOpen, type CanOpen, type Clock, type NeedsWords } from '@farcooler/glacier-core/select/needs'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { refusalOf } from '@farcooler/glacier-core/select/thread'
import type { Refusal } from '@farcooler/glacier-core/store/store'

/// A closed row's height (ov-1751); the open item and a row under a group's
/// head are measured.
export const NEED_ROW_HEIGHT = 36
const LIST = 'needs'

/// Presses this close together, in ms and px, are one double-click, for a
/// browser or a finger that counts the second as a new click.
const DOUBLE_MS = 500
const DOUBLE_PX = 24

export interface NeedsProps {
  words: NeedsWords
  /// The host's clock, for the rows' ages.
  clock: Clock
  /// Enter, or the open item's ticket link: the ticket `need.task`, on the runner and workspace the item is from.
  onTicket(need: Entity<'need'>): void
  /// Where that link goes, for a new tab.
  ticketHref(need: Entity<'need'>): string
  /// An Open answer: the agent's terminal.
  onTerminal(terminal: string): void
  /// A review's button: the changes of the ticket `need.task`.
  onChanges(need: Entity<'need'>): void
  /// Whether an Open answer has somewhere to go; without one it isn't offered.
  canOpen: CanOpen
  /// Why the runner didn't take an answer, as a sentence (the core's, by way of the app layer).
  notTaken?(refusal: Refusal): string
  /// What is wrong with a runner whose items can't be listed (it can't be
  /// reached, or waits to be connected), each with its one action.
  notes?: readonly NeedsNote[]
}

export interface NeedsNote {
  runner: string
  text: string
  /// The button's words (Connect, Reconnect), when there is something to do.
  action?: string
  run?(): void
}

/// The open item's GitHub link, which a key presses as a click would: a new
/// tab, with no opener and no referrer.
function followLink(list: HTMLElement | null): void {
  list?.querySelector<HTMLAnchorElement>('.g-need[data-open] a[data-link]')?.click()
}

export function Needs(props: NeedsProps): ReactNode {
  const { words } = props
  const { actions, store } = useGlacier()
  useTopic({ kind: 'needs' })
  const lines = useSelector(needLines, sameItems)
  const chosen = useSelector(state => state.ui.active[LIST] ?? null)
  const opening = useSelector(state => state.topics.needs?.status !== 'live')
  // What this visit last showed open, and its place in the list.
  const held = useRef<{ id: string; at: number } | null>(null)
  const listed = chosen !== null && lines.some(line => lineNeed(line) === chosen)
  // It left without an answer from here: nothing opens in its place by itself.
  const gone = !listed && held.current !== null && lines.length > 0
  const open = listed ? chosen : gone || !lines.length ? null : lineNeed(lines[0])
  // The row now where it was: where J, K and Enter go on from.
  const near = gone ? lineNeed(lines[Math.min(held.current!.at, lines.length - 1)]) : null
  // The item whose reply field takes the focus as it opens.
  const [replying, setReplying] = useState<string | null>(null)
  // The item whose answer was last refused here, and why, in the store's record of it.
  const [refused, setRefused] = useState<string | null>(null)
  const refusal = useSelector(useCallback(state => refused === null ? undefined : refusalOf(refused)(state), [refused]))
  const why = refusal && (props.notTaken?.(refusal) || words.refused)
  const back = useSelector(useCallback(state => refused === null ? undefined : needOf(refused)(state), [refused]))
  const list = useRef<HTMLDivElement | null>(null)
  const goneNote = useRef<HTMLParagraphElement | null>(null)

  // When the open item last changed, on the events' own clock.
  const openedAt = useRef(0)
  useLayoutEffect(() => { openedAt.current = performance.now() }, [open])

  const shown = lines.length > 0
  useLayoutEffect(() => { if (shown && list.current) claimFocus(list.current) }, [shown])

  useLayoutEffect(() => {
    if (open !== null) {
      held.current = { id: open, at: lines.findIndex(line => lineNeed(line) === open) }
      actions.activate(LIST, open)
    } else if (!lines.length) held.current = null
  }, [open, lines, actions])

  // The focus was in the item that left: the list takes it. Not from a reply,
  // whose next keys are still words: there the note does, and they press nothing.
  useLayoutEffect(() => {
    if (!gone || !list.current || list.current.ownerDocument.activeElement !== list.current.ownerDocument.body) return
    const wrote = store.read().ui.replies[held.current!.id] !== undefined
    if (wrote) goneNote.current?.focus()
    else giveFocus(list.current)
  }, [gone, store])

  const show = useCallback((id: string): void => {
    setReplying(null)
    actions.activate(LIST, id)
  }, [actions])

  const reply = useCallback((id: string): void => {
    const field = list.current?.querySelector<HTMLTextAreaElement>('.g-need[data-open] textarea')
    if (field) return field.focus()
    actions.reply(id, store.read().ui.replies[id] ?? '')
    setReplying(id)
  }, [actions, store])

  const answer = useCallback((need: Entity<'need'>, press: NeedAnswer['press']): void => {
    if (press.how === 'open') return props.onTerminal(press.terminal)
    if (press.how === 'changes') return props.onChanges(need)
    const next = nextOpen(needLines(store.read()), need.id)
    if (next) actions.activate(LIST, next)
    // Nothing is left to read: what comes next opens, as on a first visit.
    else held.current = null
    setReplying(null)
    setRefused(null)
    if (list.current) giveFocus(list.current)
    // Refused, it is back in the list. The item opened since stays open, since
    // the next key is meant for that one: the note leads back.
    void actions.answer(need.id, press).then(ok => { if (!ok) setRefused(need.id) })
  }, [actions, store, props.onTerminal, props.onChanges])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || !open) return
    const target = event.target as HTMLElement
    if (target.closest('textarea, input')) return
    const need = store.read().server.need.byId.get(open)
    if (!need) return
    // A held key answers once: the next item opens at once, and nobody has read it yet.
    if (event.repeat) return
    if (/^[1-9]$/.test(event.key)) {
      // While a reply is open its answers aren't on screen, and none is pressed.
      if (store.read().ui.replies[need.id] !== undefined) return
      const offered = answersOf(need, props.canOpen)
      const n = Number(event.key)
      const chosenAnswer = offered[n - 1]
      if (!chosenAnswer) {
        // The number after the answers is the link.
        if (need.link && n === offered.length + 1) { event.preventDefault(); followLink(list.current) }
        return
      }
      event.preventDefault()
      answer(need, chosenAnswer.press)
    } else if ((event.key === 'r' || event.key === 'R') && need.reply && !event.shiftKey) {
      event.preventDefault()
      reply(need.id)
    }
  }

  // The run of presses in one place that the last press belongs to, and whether that press is dropped.
  const run = useRef({ start: 0, at: 0, x: 0, y: 0, drop: false })
  const onMouseDown = (event: MouseEvent): void => {
    const last = run.current
    const again = event.detail > 1
      || (event.timeStamp - last.at < DOUBLE_MS && Math.hypot(event.clientX - last.x, event.clientY - last.y) < DOUBLE_PX)
    const start = again ? last.start : event.timeStamp
    const drop = again && openedAt.current >= start
    run.current = { start, at: event.timeStamp, x: event.clientX, y: event.clientY, drop }
    // The focus stays on the list, not on a button of the item that just opened.
    if (drop) event.preventDefault()
  }
  const onClick = (event: MouseEvent): void => {
    // A click with no press (a key, a screen reader) has no detail and is never dropped.
    if (!event.detail || !run.current.drop) return
    event.preventDefault()
    event.stopPropagation()
  }

  const keyOf = useCallback((i: number) => lineNeed(lines[i]), [lines])
  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    const id = lineNeed(line)
    return (
      <NeedRow id={id} active={active} head={line.startsWith('^')} open={id === open} words={words} clock={props.clock} canOpen={props.canOpen}
        replying={replying === id} onAnswer={answer} onReply={() => reply(id)}
        onCancelReply={() => { setReplying(null); actions.reply(id, null); if (list.current) giveFocus(list.current) }}
        onTicket={props.onTicket} ticketHref={props.ticketHref} onChoose={() => show(id)} />
    )
  }, [lines, open, words, props.clock, props.canOpen, replying, answer, reply, show, props.onTicket, props.ticketHref, actions])

  return (
    <section className="g-screen g-needs" aria-labelledby="g-needs-title">
      <header className="g-head">
        <h1 id="g-needs-title">{words.title}</h1>
      </header>
      {why && (
        <div className="g-needs-note" role="status">
          <span>{why}</span>
          {back && back.id !== open && (
            <Button variant="ghost" data-back={back.id} onClick={() => {
              show(back.id)
              // Its words are waiting in the field: go on writing.
              if (store.read().ui.replies[back.id] !== undefined) setReplying(back.id)
              else if (list.current) giveFocus(list.current)
            }}>{back.title}</Button>
          )}
        </div>
      )}
      {gone && <p ref={goneNote} className="g-needs-gone" role="status" tabIndex={-1}>{words.gone}</p>}
      {props.notes?.map(note => (
        <p key={note.runner} className="g-needs-runner" role="status" data-runner={note.runner}>
          <span>{note.text}</span>
          {note.action && note.run && <Button variant="ghost" onClick={note.run}>{note.action}</Button>}
        </p>
      ))}
      <div className="g-body" aria-busy={opening} onKeyDown={onKeyDown} onMouseDownCapture={onMouseDown} onClickCapture={onClick} title={words.keys}>
        {opening && !lines.length ? <Skeleton rows={4} label={words.opening} />
          : !lines.length ? <div className="g-needs-empty"><EmptyState title={words.empty} /></div>
          : (
            <VirtualList
              label={words.label}
              idPrefix="g-needs"
              entry
              listRef={list}
              count={lines.length}
              keyOf={keyOf}
              row={row}
              estimate={NEED_ROW_HEIGHT}
              activeKey={open ?? near}
              onActive={key => show(near ?? key)}
              onOpen={index => {
                if (near !== null) return show(near)
                const need = store.read().server.need.byId.get(lineNeed(lines[index]))
                if (need?.task) props.onTicket(need)
                // No ticket: its pull request is where it goes on.
                else if (need?.link && lineNeed(lines[index]) === open) followLink(list.current)
              }}
            />
          )}
      </div>
    </section>
  )
}

interface RowProps {
  id: string
  /// The list's cursor is on it: its line wears the ring and the fill.
  active: boolean
  /// Its group's head goes above it.
  head: boolean
  open: boolean
  replying: boolean
  words: NeedsWords
  clock: Clock
  canOpen: CanOpen
  onAnswer(need: Entity<'need'>, press: NeedAnswer['press']): void
  onReply(): void
  onCancelReply(): void
  onTicket(need: Entity<'need'>): void
  ticketHref(need: Entity<'need'>): string
  onChoose(): void
}

/// One item: renders when it changes, opens, or closes, and at no other time.
const NeedRow = memo(function NeedRow(props: RowProps): ReactNode {
  const need = useSelector(useCallback(needOf(props.id), [props.id]))
  if (!need) return null
  const line = (
    <div className="g-need-line" data-active={props.active || undefined} data-pending={need.pending} onClick={props.onChoose}>
      <StatusGlyph status={need.glyph} />
      <span className="g-key">{need.key}</span>
      <span className="g-title">{need.title}</span>
      {need.meta && <span className="g-need-meta">{need.meta}</span>}
      <Age ages={props.words.ages} since={need.since} clock={props.clock} />
    </div>
  )
  return (
    <div className="g-need" data-open={props.open || undefined} data-need={need.id} data-ticket={need.ticket}>
      {props.head && <GroupHead group={need.group} title={need.groupTitle} />}
      {props.open ? (
        <div className="g-need-card">
          {line}
          <OpenItem need={need} {...props} />
        </div>
      ) : line}
    </div>
  )
})

/// An item's age. It reads the clock itself, so a tick draws the ages whose
/// words changed and no row.
function Age({ ages, since, clock }: { ages: NeedsWords['ages']; since: number; clock: Clock }): ReactNode {
  return <span className="g-age">{useSyncExternalStore(clock.subscribe, () => ageIn(ages, since, clock.read()))}</span>
}

function GroupHead(props: { group: string; title: string }): ReactNode {
  const size = useSelector(useCallback(groupSize(props.group), [props.group]))
  return <div className="g-need-head" role="presentation">{props.title}<span className="g-need-count">{size}</span></div>
}

/// The open item: what it is and the ticket it is on, its whole text, and its
/// answers, the recommended one filled. A key or click inside it stays inside
/// it: Enter on a button presses the button, not the list's Enter.
function OpenItem(props: RowProps & { need: Entity<'need'> }): ReactNode {
  const { need, words } = props
  const { actions } = useGlacier()
  // Kept in the store, so they outlast this row: undefined is no reply being written.
  const text = useSelector(useCallback(state => state.ui.replies[need.id], [need.id]))
  const writing = text !== undefined
  const field = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => {
    const node = field.current
    if (!props.replying || !writing || !node) return
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
  }, [props.replying, writing])
  // The key that opened the reply may still be down: what it repeats isn't the reply's.
  const held = useRef(true)
  const send = (): void => {
    const body = text?.trim()
    if (!body || !need.reply) return
    props.onAnswer(need, { how: 'decide', task: need.reply.task, body })
  }
  const offered = answersOf(need, props.canOpen)
  const paragraphs = need.body.split(/\n\s*\n/).filter(p => p.trim())
  return (
    <div className="g-need-body" onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() }}>
      <p className="g-need-about">
        {need.about}
        {need.task && need.ticket && <>{' '}<a className="g-need-ref" href={props.ticketHref(need)} title={words.openTicket}
          onClick={event => {
            // ⌘ or Ctrl opens it in a new tab, as any link.
            if (event.metaKey || event.ctrlKey || event.shiftKey) return
            event.preventDefault()
            props.onTicket(need)
          }}>
          {need.ticket}{need.ticketTitle ? ` · ${need.ticketTitle}` : ''}
        </a></>}
      </p>
      {paragraphs.map((paragraph, i) => <p key={i} className="g-need-text">{paragraph}</p>)}
      {writing && need.reply ? (
        <form className="g-need-reply" onSubmit={event => { event.preventDefault(); send() }}>
          <textarea aria-label={words.replyLabel} placeholder={words.replyLabel} rows={2} value={text} ref={field}
            onChange={event => actions.reply(need.id, event.target.value)}
            onKeyDown={event => {
              if (event.repeat && held.current) return event.preventDefault()
              held.current = false
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); props.onCancelReply() }
              else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() }
            }} />
          <div className="g-need-answers">
            <Button variant="primary" type="submit" disabled={!text.trim()}>{words.send}</Button>
            <Button variant="ghost" onClick={props.onCancelReply}>{words.cancel}</Button>
          </div>
        </form>
      ) : (
        <div className="g-need-answers">
          {offered.map((answer, i) => (
            <Button key={answer.id} variant={answer.primary ? 'primary' : 'secondary'} data-destructive={answer.destructive || undefined}
              aria-keyshortcuts={i < 9 ? String(i + 1) : undefined} title={i < 9 ? String(i + 1) : undefined}
              onClick={() => props.onAnswer(need, answer.press)}>
              {answer.title}
            </Button>
          ))}
          {need.link && (
            <a className="ui-button" data-ui="button" data-variant={offered.some(a => a.primary) ? 'secondary' : 'primary'} data-link=""
              href={need.link} target="_blank" rel="noopener noreferrer"
              aria-keyshortcuts={offered.length < 9 ? String(offered.length + 1) : undefined}
              title={offered.length < 9 ? String(offered.length + 1) : undefined}>
              <span className="ui-button-label">{words.onGitHub}</span>
            </a>
          )}
          {need.reply && <Button variant="ghost" aria-keyshortcuts="R" title="R" onClick={props.onReply}>{words.reply}</Button>}
        </div>
      )}
    </div>
  )
}
