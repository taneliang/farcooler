/// The Plan (ov-1758; ov-1751 §3, plan.html): the order of work. What runs now
/// and the agent slots it takes, what is next and why each ticket waits, the
/// initiatives, and what was decided for you.
///
/// - A ticket's row opens the ticket. An initiative's opens its Next line to
///   change, in place. A ruling's opens to what would reverse it, and Keep;
///   Keep all is in the section's head.
/// - Reorder opens the app's drag dialog, on a desktop or a tablet, not a phone.
/// - The topic is the four sections and nothing else of the board
///   (glacier-plan-link.ts). Each row selects its own entity, so a change
///   draws that row and no other.
/// - The keyboard: J / K (and the arrows) through every line, Enter opens it,
///   Tab goes to the active line's own buttons.
///
/// Every word is the core's (R-112).

import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { Button, EmptyState, Field, Icon, Skeleton, StatusGlyph } from '../../ui'
import { VirtualList } from '../components/list/VirtualList'
import { fill } from '@farcooler/glacier-core/select/ticket'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { PlanWrite } from '@farcooler/glacier-core/protocol/transport'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { idOfLine, mayReorder, planLines, planNote, planRowOf, sectionOf, type PlanLine } from '@farcooler/glacier-core/select/plan'
import type { Refusal } from '@farcooler/glacier-core/store/store'

/// A row's height in px until it is measured: a title with a line under it (ov-1751).
const ROW_HEIGHT = 52

/// The page's own words, from the core (`glacierPlanWords`).
export interface PlanWords {
  label: string
  loading: string
  reorder: string
  reorderHint: string
  /// How long a step has run, with `{age}`.
  inStep: string
  keep: string
  keepHint: string
  keepAll: string
  more: string
  /// The Next line's field, and how it is opened.
  next: string
  nextHint: string
  edit: string
  save: string
  cancel: string
  /// What a refusal is about.
  keptWhat: string
  keptAllWhat: string
  nextWhat: string
}

type Row = Entity<'planRow'>

export interface PlanProps {
  workspace: string
  /// The screen's name, in the core's words.
  title: string
  words: PlanWords
  onTicket(ticket: { task: string; key: string; title: string }): void
  onReorder(): void
  /// The age of a timestamp.
  age(ms: number): string
  /// Why the runner didn't take a change to `what`, as a sentence.
  notTaken(refusal: Refusal, what: string): string
  /// The page is a phone's width: 48 px rows, without the id.
  narrow?: boolean
  /// The window is a phone's, which has no Reorder.
  phone?: boolean
}

/// What every line is given: the same object for as long as the page's props are.
interface Shared {
  words: PlanWords
  age(ms: number): string
  onOpen(id: string): void
  onClose(id: string): void
  onMore(): Promise<void>
  /// Send a change made at the line `at`. True once the runner took it.
  send(at: string, write: PlanWrite): Promise<boolean>
}

export function Plan(props: PlanProps): ReactNode {
  const { workspace, words, age, notTaken, onTicket } = props
  const { actions, store, sync } = useGlacier()
  useTopic({ kind: 'plan', workspace })
  const topicKey = `plan:${workspace}`
  const lines = useSelector(useMemo(() => planLines(workspace), [workspace]), sameItems)
  const note = useSelector(useMemo(() => planNote(workspace), [workspace]))
  const reorder = useSelector(useMemo(() => mayReorder(workspace), [workspace])) && !props.phone
  const activeKey = useSelector(state => state.ui.active.plan ?? null)
  /// The one initiative or ruling opened in place.
  const [opened, setOpened] = useState<string | null>(null)
  /// What the last refused change said, at the line it was made on.
  const [said, setSaid] = useState<{ at: string; text: string } | null>(null)
  const open = useCallback((id: string) => {
    actions.activate('plan', `row:${id}`)
    const row = planRowOf(id)(store.read())
    if (row?.task) onTicket({ task: row.task, key: row.key ?? '', title: row.title })
    else if (row && opens(row)) setOpened(was => (was === id ? null : id))
  }, [actions, store, onTicket])
  // The keyboard's row is in view when the page opens: Back from a ticket returns to its line. The list always draws it,
  // so it is there to scroll to.
  const shown = lines.length > 0
  useEffect(() => {
    const at = activeKey === null ? -1 : lines.indexOf(activeKey as PlanLine)
    if (at >= 0) document.getElementById(`g-plan-${at}`)?.scrollIntoView({ block: 'nearest' })
    // Not when the rows or the choice move: that would take the page from where it is being read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown])
  const close = useCallback((id: string) => setOpened(was => (was === id ? null : was)), [])
  const send = useCallback(async (at: string, write: PlanWrite) => {
    setSaid(null)
    const refusal = await actions.plan(write)
    if (refusal) setSaid({ at, text: notTaken(refusal, write.action === 'next' ? words.nextWhat : write.action === 'keep' ? words.keptWhat : words.keptAllWhat) })
    return !refusal
  }, [actions, notTaken, words])
  const onMore = useCallback(() => sync.older({ kind: 'plan', workspace }).catch(() => {}), [sync, workspace])
  const shared = useMemo<Shared>(() => ({ words, age, onOpen: open, onClose: close, onMore, send }), [words, age, open, close, onMore, send])
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    const id = idOfLine(line)
    const failed = said?.at === id ? said.text : null
    return line.startsWith('row:') ? <PlanRow id={id} active={active} opened={opened === id} said={failed} shared={shared} />
      : <SectionLine line={line} active={active} said={failed} workspace={workspace} shared={shared} />
  }, [lines, opened, said, shared, workspace])
  return (
    <section className="g-screen g-plan" data-phone={props.narrow || undefined} aria-labelledby="g-plan-title">
      <header className="g-head g-board-head" data-drag>
        <h1 id="g-plan-title">{props.title}</h1>
        {reorder && <Button variant="ghost" className="g-plan-reorder" title={words.reorderHint} aria-haspopup="dialog" onClick={props.onReorder}>{words.reorder}</Button>}
      </header>
      <Body topicKey={topicKey} note={note} empty={!lines.length} words={words}>
        <Minutes>
          <VirtualList
            label={words.label}
            idPrefix="g-plan"
            entry
            count={lines.length}
            keyOf={keyOf}
            row={row}
            estimate={ROW_HEIGHT}
            activeKey={activeKey}
            onActive={key => actions.activate('plan', key)}
            onOpen={i => {
              if (lines[i].startsWith('row:')) open(idOfLine(lines[i]))
              else if (lines[i].startsWith('more:')) void onMore()
            }}
          />
        </Minutes>
      </Body>
    </section>
  )
}

/// Whether a row has something to open in place.
const opens = (row: Row): boolean => row.edit !== undefined || !!row.more || !!row.keep

/// The list's box, busy until the topic is live. Its own component so that the topic going live doesn't draw the list
/// (as the Board's, ov-1834).
function Body(props: { topicKey: string; note: string | null; empty: boolean; words: PlanWords; children: ReactNode }): ReactNode {
  const live = useSelector(state => state.topics[props.topicKey]?.status === 'live')
  const over = props.note ? <EmptyState title={props.note} /> : props.empty ? <Skeleton rows={8} label={props.words.loading} /> : null
  return <div className="g-body" aria-busy={!live}>{over}{props.children}</div>
}

/// A section's head, the sentence under it while it is empty, or the button for more of it.
const SectionLine = memo(function SectionLine({ line, active, said, workspace, shared }: {
  line: PlanLine; active: boolean; said: string | null; workspace: string; shared: Shared
}): ReactNode {
  const { words } = shared
  const id = idOfLine(line)
  const section = useSelector(useMemo(() => sectionOf(id), [id]))
  const [busy, setBusy] = useState(false)
  if (!section) return null
  const stop = active ? 0 : -1
  const during = (work: Promise<unknown>): void => {
    setBusy(true)
    void work.finally(() => setBusy(false))
  }
  if (line.startsWith('empty:')) return <p className="g-plan-empty">{section.empty}</p>
  if (line.startsWith('more:')) {
    return <div className="g-plan-more" data-active={active || undefined}>
      <Button variant="ghost" tabIndex={stop} loading={busy} onClick={() => during(shared.onMore())}>{words.more}</Button>
    </div>
  }
  return <>
    <div className="g-plan-head" data-section={id.slice(id.indexOf(':') + 1)} data-active={active || undefined} role="presentation">
      <span>{section.title}</span>
      {section.note && <span className="g-plan-note">{section.note}</span>}
      {section.keepAll && <Button variant="ghost" className="g-plan-keep-all" tabIndex={stop} loading={busy}
        onClick={() => during(shared.send(id, { action: 'keepAll', workspace }))}>{words.keepAll}</Button>}
    </div>
    {said && <p className="g-plan-said" role="alert">{said}</p>}
  </>
})

/// One line: a ticket, an initiative or a ruling. It renders when its own entity or its opening changes, and at no
/// other time.
const PlanRow = memo(function PlanRow({ id, active, opened, said, shared }: {
  id: string; active: boolean; opened: boolean; said: string | null; shared: Shared
}): ReactNode {
  const { words } = shared
  const row = useSelector(useMemo(() => planRowOf(id), [id]))
  const [busy, setBusy] = useState(false)
  const at = useRef<HTMLDivElement>(null)
  // One opened at the list's edge is brought in view whole, with its buttons.
  useEffect(() => { if (opened) at.current?.scrollIntoView({ block: 'nearest' }) }, [opened])
  if (!row) return null
  const stop = active ? 0 : -1
  const inPlace = !row.task && opens(row)
  const next = async (text: string): Promise<boolean> => {
    if (text === row.edit) return true
    setBusy(true)
    const taken = await shared.send(id, { action: 'next', workspace: row.workspace, initiative: id, text })
    setBusy(false)
    return taken
  }
  return (
    <div ref={at} className="g-plan-row" data-row={row.key ?? row.title} data-opened={opened || undefined} data-active={active || undefined}>
      <button type="button" className="g-plan-line" tabIndex={-1} aria-expanded={inPlace ? opened : undefined}
        title={row.edit !== undefined ? words.edit : undefined} onClick={() => shared.onOpen(id)}>
        {row.glyph ? <StatusGlyph status={row.glyph} progress={row.progress} /> : <span className="g-plan-icon">{row.icon && <Icon of={row.icon} />}</span>}
        <span className="g-key">{row.key}</span>
        <span className="g-plan-words">
          <span className="g-plan-title" title={row.detail ?? row.title}>{row.title}</span>
          <span className="g-plan-sub">{row.sub}{!!row.stepSince && <> · <InStep since={row.stepSince} shared={shared} /></>}</span>
          {row.stale && <span className="g-plan-stale">{row.stale}</span>}
        </span>
        <span className="g-plan-time">{row.meta ?? (row.since !== undefined && <Age since={row.since} age={shared.age} />)}</span>
      </button>
      {opened && row.edit !== undefined && <NextLine text={row.edit} busy={busy} words={words} onSave={next} onClose={() => shared.onClose(id)} />}
      {opened && row.edit === undefined && (
        <div className="g-plan-open">
          {row.more && <p>{row.more}</p>}
          {row.keep && <Button title={words.keepHint} tabIndex={stop} onClick={event => {
            toList(event.currentTarget)
            void shared.send(id, { action: 'keep', workspace: row.workspace, ruling: id })
          }}>{words.keep}</Button>}
        </div>
      )}
      {said && <p className="g-plan-said" role="alert">{said}</p>}
    </div>
  )
})

/// Give the list the focus of something in a row that is about to go.
const toList = (from: Element | null): void => from?.closest<HTMLElement>('.v-list')?.focus()

/// An initiative's Next line, being changed. What is typed is kept until the runner takes it.
function NextLine({ text, busy, words, onSave, onClose }: {
  text: string; busy: boolean; words: PlanWords; onSave(text: string): Promise<boolean>; onClose(): void
}): ReactNode {
  const [value, setValue] = useState(text)
  const form = useRef<HTMLFormElement>(null)
  const leave = (): void => {
    toList(form.current)
    onClose()
  }
  return (
    <form ref={form} className="g-plan-next" onSubmit={event => { event.preventDefault(); if (!busy) void onSave(value.trim()).then(taken => { if (taken) leave() }) }}
      onKeyDown={event => {
        // The list's keys are the field's letters here.
        event.stopPropagation()
        if (event.key !== 'Escape') return
        event.preventDefault()
        leave()
      }}>
      <Field label={words.next} placeholder={words.nextHint} value={value} maxLength={500} autoFocus readOnly={busy} onChange={event => setValue(event.target.value)} />
      <span className="g-plan-acts">
        <Button type="submit" loading={busy}>{words.save}</Button>
        <Button variant="ghost" onClick={leave}>{words.cancel}</Button>
      </span>
    </form>
  )
}

/// Ages move with the time, on the beat of the `Minutes` around the list, while their row does not.
function Age(props: { since: number; age(ms: number): string }): ReactNode {
  return <>{useAge(props.age, props.since)}</>
}

function InStep({ since, shared }: { since: number; shared: Shared }): ReactNode {
  return <>{fill(shared.words.inStep, { age: useAge(shared.age, since) })}</>
}
