/// The Plan (ov-1758; ov-1751 §3, plan.html), the one screen (ov-2074): the
/// order of work. What runs now and the agent slots it takes, what is next and
/// why each ticket waits, the initiatives, and what was decided for you. React
/// Native primitives, drawn natively on Android and iOS and through
/// react-native-web on the web.
///
/// - A ticket's row opens the ticket. An initiative's opens its Next line to
///   change, in place. A ruling's opens to what would reverse it, and Keep;
///   Keep all is in the section's head.
/// - Reorder gives each ticket that is next, and each initiative, a button to
///   move it up and one down, for a finger or the Tab key. On the web
///   Alt+Up and Alt+Down move the keyboard's row without it. Where a step
///   leads is the core's: the runner ranks what is next, and a step stays in
///   its rank.
/// - The topic is the four sections and nothing else of the board
///   (glacier-plan-link.ts). Each row selects its own entity, so a change
///   draws that row and no other.
/// - The keyboard, on the web: J / K (and the arrows) through every line,
///   Enter opens it, Tab goes to the active line's own buttons.
///
/// What differs by platform is the kit the host hands in (`PlanKit`), and the
/// look, as in Landings.tsx. A row's own elements are `box`, `words` and a
/// plain button: a screen of them is drawn on every switch, in 16 ms.
///
/// Every word is the core's (R-112).

import { createElement, Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ComponentType, type ReactNode } from 'react'
import { Pressable, StyleSheet, View } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { PlanWrite } from '@farcooler/glacier-core/protocol/transport'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { idOfLine, mayReorder, planLines, planNote, planRowOf, sectionOf, type PlanLine } from '@farcooler/glacier-core/select/plan'
import { fill } from '@farcooler/glacier-core/select/ticket'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { headOf, lineUnder, MARK, partOf, wordsAt } from './group'
import { look } from './look'
import { useLarge } from './large'
import { box, lines as allOf, title as titled, words as say } from './plain'
import { Hand } from './hand'
import { Selectable } from './selectable'
import { Text } from './text'
import { space, useTheme, type Theme } from './theme'
import { WEB } from './web'

/// The page's own words, from the core (`glacierPlanWords`).
export interface PlanWords {
  label: string
  loading: string
  /// The button that shows the rows' move buttons, what it does, and the one that puts them away.
  reorder: string
  reorderHint: string
  done: string
  /// A row's move buttons, each with `{what}` for the row, and the keys that do the same.
  moveUp: string
  moveDown: string
  moveKeys: string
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
  moveWhat: string
}

type Row = Entity<'planRow'>
type Glyph = NonNullable<Row['glyph']>

/// A line of the list: one of the core's, or in the app the Reorder button over them.
export type PlanListLine = PlanLine | 'bar'

export interface PlanListProps {
  /// The list's accessible name.
  label: string
  lines: readonly PlanListLine[]
  row(index: number, active: boolean): ReactNode
  /// The keyboard's row, by its line.
  activeKey: string | null
  onActive(line: string): void
  /// Enter on the keyboard's row.
  onOpen(index: number): void
}

/// What each platform draws its own way. `stop` is 0 on the keyboard's row, whose buttons are the tab stops, else -1.
export interface PlanKit {
  List: ComponentType<PlanListProps>
  Glyph: ComponentType<{ status: Glyph; progress?: number }>
  Icon: ComponentType<{ of: NonNullable<Row['icon']> }>
  Loading: ComponentType<{ label: string }>
  /// The symbol over the words said in place of the sections, where the platform has one there.
  EmptyMark?: ComponentType
  Button: ComponentType<{
    label: string; kind: 'reorder' | 'keep' | 'keepAll' | 'more'; hint?: string; busy?: boolean; stop: 0 | -1; pressed?: boolean; onPress(): void
  }>
  /// One step up or down. At the end of the order it stays, and does nothing.
  Move: ComponentType<{ up: boolean; label: string; hint: string; off: boolean; stop: 0 | -1; onPress(): void }>
  /// An initiative's Next line, being changed.
  NextLine: ComponentType<{ value: string; onChange(value: string): void; words: PlanWords; busy: boolean; onSubmit(): void; onClose(): void }>
}

export interface PlanProps {
  workspace: string
  /// The screen's name, in the core's words.
  title: string
  words: PlanWords
  kit: PlanKit
  onTicket(ticket: { task: string; key: string; title: string }): void
  /// The age of a timestamp.
  age(ms: number): string
  /// Why the runner didn't take a change to `what`, as a sentence.
  notTaken(refusal: Refusal, what: string): string
  /// The page is a phone's width: rows without the id, 48 px on the web.
  narrow?: boolean
}

/// What every line is given: the same object for as long as the page's props are.
interface Shared {
  words: PlanWords
  kit: PlanKit
  t: Theme
  s: Styles
  /// The person's text is large (large.ts).
  large: boolean
  age(ms: number): string
  onOpen(id: string): void
  onClose(id: string): void
  onMore(): Promise<void>
  /// Move the row a step. Done once this press is: sent and the Plan says so, or dropped.
  onMove(id: string, up: boolean): Promise<void>
  /// Send a change made at the line `at`. True once the runner took it.
  send(at: string, write: PlanWrite): Promise<boolean>
}

const WHAT: Record<PlanWrite['action'], 'nextWhat' | 'keptWhat' | 'keptAllWhat' | 'moveWhat'> = {
  next: 'nextWhat', keep: 'keptWhat', keepAll: 'keptAllWhat', moveTicket: 'moveWhat', moveTheme: 'moveWhat',
}

export function Plan(props: PlanProps): ReactNode {
  const { workspace, words, kit, age, notTaken, onTicket } = props
  const { actions, store, sync } = useGlacier()
  const t = useTheme()
  const s = stylesFor(t)
  const large = useLarge()
  const narrow = !!props.narrow
  useTopic({ kind: 'plan', workspace })
  const topicKey = `plan:${workspace}`
  const held = useSelector(useMemo(() => planLines(workspace), [workspace]), sameItems)
  const note = useSelector(useMemo(() => planNote(workspace), [workspace]))
  const may = useSelector(useMemo(() => mayReorder(workspace), [workspace]))
  const [ordering, setOrdering] = useState(false)
  const reordering = ordering && may
  const lines = useMemo<readonly PlanListLine[]>(() => (WEB || !may || !held.length ? held : ['bar', ...held]), [held, may])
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
  const close = useCallback((id: string) => setOpened(was => (was === id ? null : was)), [])
  const send = useCallback(async (at: string, write: PlanWrite) => {
    setSaid(null)
    const refusal = await actions.plan(write)
    if (refusal) setSaid({ at, text: notTaken(refusal, words[WHAT[write.action]]) })
    return !refusal
  }, [actions, notTaken, words])
  // Moves go one at a time, in the order pressed: each starts from where the Plan says the one before left the row.
  // One refused, or that left its row where it was, drops those behind it.
  const moves = useRef({ last: Promise.resolve(), dropped: 0 })
  const move = useCallback((id: string, up: boolean): Promise<void> => {
    actions.activate('plan', `row:${id}`)
    const queue = moves.current
    const dropped = queue.dropped
    return (queue.last = queue.last.then(async () => {
      if (dropped !== queue.dropped) return
      const row = planRowOf(id)(store.read())
      const to = up ? row?.up : row?.down
      if (!row || !to) return
      const write: PlanWrite = row.task
        ? { action: 'moveTicket', workspace: row.workspace, ticket: row.task, anchor: to, after: !up }
        : { action: 'moveTheme', workspace: row.workspace, initiative: id, to: Number(to) }
      const taken = await send(id, write)
      const now = planRowOf(id)(store.read())
      if (!taken || (now?.up === row.up && now?.down === row.down)) queue.dropped++
    }))
  }, [actions, store, send])
  const onMore = useCallback(() => sync.older({ kind: 'plan', workspace }).catch(() => {}), [sync, workspace])
  const shared = useMemo<Shared>(
    () => ({ words, kit, t, s, large, age, onOpen: open, onClose: close, onMore, onMove: move, send }),
    [words, kit, t, s, large, age, open, close, onMore, move, send],
  )
  const reorder = may && !!held.length && (
    <kit.Button kind="reorder" label={reordering ? words.done : words.reorder} hint={words.reorderHint} pressed={reordering} stop={0} onPress={() => setOrdering(was => !was)} />
  )
  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    if (line === 'bar') return <View style={s.bar}>{reorder}</View>
    const id = idOfLine(line)
    const failed = said?.at === id ? said.text : null
    // Where it is in its group's card. The web's rows have none, and nothing here for one to draw again for.
    return line.startsWith('row:')
      ? <PlanRow id={id} active={active} opened={opened === id} reordering={reordering} said={failed} shared={shared}
        {...(!WEB && { first: !lines[i - 1]?.startsWith('row:'), last: !lines[i + 1]?.startsWith('row:') })} />
      : <SectionLine line={line} active={active} said={failed} workspace={workspace} shared={shared} />
  }, [lines, opened, said, reordering, shared, workspace, reorder, s])
  /// Alt+Up and Alt+Down, which the list leaves to whoever is around it.
  const keys = (event: { altKey: boolean; key: string; preventDefault(): void }): void => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
    const line = store.read().ui.active.plan
    if (!line?.startsWith('row:')) return
    event.preventDefault()
    void move(idOfLine(line as PlanLine), event.key === 'ArrowUp')
  }
  return (
    <View {...look(s.screen, { c: 'g-screen g-plan g-rn', role: 'region', 'aria-labelledby': 'g-plan-title', onKeyDown: keys, data: { phone: narrow || undefined, reordering: reordering || undefined } })}>
      {WEB && (
        <View {...look(undefined, { c: 'g-head g-board-head', data: { drag: true } })}>
          <Text {...look(undefined, { role: 'heading', 'aria-level': 1, nativeID: 'g-plan-title' })}>{props.title}</Text>
          {reorder}
        </View>
      )}
      <Body topicKey={topicKey} note={note} empty={!held.length} loading={words.loading} kit={kit} s={s}>
        <Minutes>
          <kit.List
            label={words.label}
            lines={lines}
            row={row}
            activeKey={activeKey}
            onActive={key => actions.activate('plan', key)}
            onOpen={i => {
              const line = lines[i]
              if (line.startsWith('row:')) open(idOfLine(line as PlanLine))
              else if (line.startsWith('more:')) void onMore()
            }}
          />
        </Minutes>
      </Body>
    </View>
  )
}

/// Whether a row has something to open in place.
const opens = (row: Row): boolean => row.edit !== undefined || !!row.more || !!row.keep

/// The list's box, busy until the topic is live, with the loading rows or the
/// note over the list while it has no rows. Its own component so that the
/// topic going live doesn't draw the list (as the Board's, ov-1834).
function Body(props: { topicKey: string; note: string | null; empty: boolean; loading: string; kit: PlanKit; s: Styles; children: ReactNode }): ReactNode {
  const { s, kit } = props
  const live = useSelector(state => state.topics[props.topicKey]?.status === 'live')
  const over = props.note
    ? <View {...look(s.center, { c: 'ui-empty' })}>{kit.EmptyMark && <kit.EmptyMark />}<Text {...look(s.emptyText, { c: 'ui-empty-title', role: 'paragraph' })}>{props.note}</Text></View>
    : props.empty ? <kit.Loading label={props.loading} /> : null
  return <View {...look(s.body, { c: 'g-body', 'aria-busy': !live })}>{WEB && over}{props.children}{!WEB && over}</View>
}

/// Give the list the focus of something in a row that is about to go.
const toList = (): void => {
  if (WEB) document.activeElement?.closest<HTMLElement>('.v-list')?.focus()
}

/// A section's head, the sentence under it while it is empty, or the button for more of it.
const SectionLine = memo(function SectionLine({ line, active, said, workspace, shared }: {
  line: PlanLine; active: boolean; said: string | null; workspace: string; shared: Shared
}): ReactNode {
  const { words, kit, s } = shared
  const id = idOfLine(line)
  const section = useSelector(useMemo(() => sectionOf(id), [id]))
  const [busy, setBusy] = useState(false)
  if (!section) return null
  const stop = active ? 0 : -1
  const during = (work: Promise<unknown>): void => {
    setBusy(true)
    void work.finally(() => setBusy(false))
  }
  if (line.startsWith('empty:')) {
    const empty = say(s.muted, { as: 'p', className: 'g-plan-empty' }, section.empty)
    return WEB ? empty : <View style={[partOf(shared.t, true, true), s.quiet]}>{empty}</View>
  }
  if (line.startsWith('more:')) {
    return box(s.more, { className: 'g-plan-more', 'data-active': active || undefined },
      <kit.Button kind="more" label={words.more} stop={stop} busy={busy} onPress={() => during(shared.onMore())} />)
  }
  return (
    <>
      {box(s.head, { className: 'g-plan-head', 'data-section': id.slice(id.indexOf(':') + 1), 'data-active': active || undefined, role: 'presentation' },
        allOf(s.headText, undefined, section.title),
        !!section.note && say([s.headCount, s.note], { className: 'g-plan-note' }, section.note),
        section.keepAll && <kit.Button kind="keepAll" label={words.keepAll} stop={stop} busy={busy}
          onPress={() => during(shared.send(id, { action: 'keepAll', workspace }))} />)}
      {said && saying(s, said)}
    </>
  )
})

/// Why a change wasn't taken, said aloud as it comes.
const saying = (s: Styles, text: string): ReactNode => WEB
  ? say(undefined, { as: 'p', className: 'g-plan-said', role: 'alert' }, text)
  : createElement(Selectable, { style: s.said, accessibilityRole: 'alert', accessibilityLiveRegion: 'polite' }, text)

/// A row's line: a plain <button> on the web, as plain.ts's parts are; in the app a Pressable, or a box where a press does nothing.
const press = (style: object[], s: Styles, web: ButtonHTMLAttributes<HTMLButtonElement>, onPress: (() => void) | undefined, ...children: ReactNode[]): ReactNode => {
  if (WEB) return createElement('button', { type: 'button', ...web, onClick: onPress }, ...children)
  const inside = createElement(Fragment, null, ...children)
  return onPress
    ? <Pressable onPress={onPress} android_ripple={s.ripple} accessibilityRole="button" accessibilityHint={web.title} aria-expanded={web['aria-expanded'] as boolean | undefined}
      style={({ pressed }: { pressed: boolean }) => [...style, pressed && s.pressed]}>{inside}</Pressable>
    : <View accessible style={style}>{inside}</View>
}

/// One line: a ticket, an initiative or a ruling. It renders when its own entity or its opening changes, and at no
/// other time.
const PlanRow = memo(function PlanRow({ id, active, opened, reordering, said, first, last, shared }: {
  id: string; active: boolean; opened: boolean; reordering: boolean; said: string | null; first?: boolean; last?: boolean; shared: Shared
}): ReactNode {
  const { words, kit, t, s, large } = shared
  const row = useSelector(useMemo(() => planRowOf(id), [id]))
  const [busy, setBusy] = useState(false)
  const [next, setNext] = useState<string | null>(null)
  const at = `g-plan-row-${id}`
  // One opened at the list's edge is brought in view whole, with its buttons.
  useEffect(() => { if (WEB && opened) document.getElementById(at)?.scrollIntoView({ block: 'nearest' }) }, [opened, at])
  // What is typed in a Next line that is closed is dropped.
  useEffect(() => { if (!opened) setNext(null) }, [opened])
  // A row that moved keeps the focus it had, which the browser drops as its element moves, and stays in view.
  const had = useRef<HTMLElement | null>(null)
  const presses = useRef(0)
  const rank = row?.rank
  useEffect(() => {
    if (!WEB || !had.current) return
    if (document.activeElement === document.body) had.current.focus()
    document.getElementById(at)?.scrollIntoView({ block: 'nearest' })
  }, [rank, at])
  if (!row) return null
  const stop = active ? 0 : -1
  const inPlace = !row.task && opens(row)
  const save = (): void => {
    const text = (next ?? row.edit ?? '').trim()
    if (busy) return
    const leave = (): void => {
      toList()
      shared.onClose(id)
    }
    if (text === row.edit) return leave()
    setBusy(true)
    void shared.send(id, { action: 'next', workspace: row.workspace, initiative: id, text }).then(taken => {
      setBusy(false)
      if (taken) leave()
    })
  }
  const movable = reordering && (row.up !== undefined || row.down !== undefined)
  const what = row.key ?? row.title
  const moves = (up: boolean): ReactNode => <kit.Move up={up} label={fill(up ? words.moveUp : words.moveDown, { what })} hint={words.moveKeys} stop={stop}
    off={(up ? row.up : row.down) === undefined} onPress={() => {
      had.current = WEB ? document.activeElement as HTMLElement : null
      presses.current++
      // Kept until the last press is done, and the row it moved is drawn.
      void shared.onMove(id, up).then(() => setTimeout(() => { if (!--presses.current) had.current = null }))
    }} />
  const glyph = row.glyph ? <kit.Glyph status={row.glyph} progress={row.progress} />
    : WEB ? createElement('span', { className: 'g-plan-icon' }, row.icon && <kit.Icon of={row.icon} />)
      : row.icon && <kit.Icon of={row.icon} />
  const sub = [row.sub, !!row.stepSince && <Fragment key="step"> · <InStep since={row.stepSince} shared={shared} /></Fragment>]
  const end = row.meta !== undefined ? row.meta : row.since !== undefined && <Age since={row.since} age={shared.age} />
  const told = [
    box(s.words, { as: 'span', className: 'g-plan-words' },
      (large || opened ? allOf : titled)(s.title, { className: 'g-plan-title', title: row.detail ?? row.title }, row.title),
      (large || opened ? allOf : titled)(s.sub, { className: 'g-plan-sub' }, ...sub),
      !!row.stale && allOf(s.stale, { className: 'g-plan-stale' }, row.stale),
      !WEB && large && say(s.end, undefined, end)),
    (WEB || !large) && say(s.end, { className: 'g-plan-time' }, end),
  ]
  const line = press([s.line, { minHeight: t.list.row }], s, {
    className: 'g-plan-line', tabIndex: -1, 'aria-expanded': inPlace ? opened : undefined, title: row.edit !== undefined ? words.edit : undefined,
  }, WEB || row.task || inPlace ? () => shared.onOpen(id) : undefined,
    glyph,
    WEB && say(undefined, { className: 'g-key' }, row.key),
    // In the app what is at the end is level with the title's first line, which the mark is beside.
    ...(WEB ? told : [box(s.told, undefined, ...told), <Hand key="hand" what={{ ticket: row.task ?? undefined, key: row.key ?? undefined, title: row.title }} open={row.task || inPlace ? () => shared.onOpen(id) : undefined} />]))
  const drawn = box(undefined, {
    id: at, className: 'g-plan-row', 'data-row': what, 'data-opened': opened || undefined, 'data-active': active || undefined,
  },
    box(s.top, { className: 'g-plan-top' }, line,
      movable && box(s.moves, { as: 'span', className: 'g-plan-moves' }, moves(true), moves(false))),
    opened && row.edit !== undefined && (
      <kit.NextLine value={next ?? row.edit} onChange={setNext} words={words} busy={busy} onSubmit={save} onClose={() => {
        toList()
        shared.onClose(id)
      }} />
    ),
    opened && row.edit === undefined && box(s.open, { className: 'g-plan-open' },
      !!row.more && (WEB ? allOf(undefined, { as: 'p' }, row.more) : <Selectable style={s.why}>{row.more}</Selectable>),
      row.keep && <kit.Button kind="keep" label={words.keep} hint={words.keepHint} stop={stop} onPress={() => {
        toList()
        void shared.send(id, { action: 'keep', workspace: row.workspace, ruling: id })
      }} />),
    said && saying(s, said))
  if (WEB) return drawn
  const rule = lineUnder(t, !!last)
  return <View testID={`plan-row-${id}`} style={partOf(t, !!first, !!last)}>{drawn}{rule && <View style={rule} />}</View>
})

/// Ages move with the time, on the beat of the `Minutes` around the list, while their row does not.
function Age(props: { since: number; age(ms: number): string }): ReactNode {
  return <>{useAge(props.age, props.since)}</>
}

function InStep({ since, shared }: { since: number; shared: Shared }): ReactNode {
  return <>{fill(shared.words.inStep, { age: useAge(shared.age, since) })}</>
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

/// The native look, by the system's own (theme.ts); the web's is glacier.css.
const make = (t: Theme) => ({ ...headOf(t), ripple: t.ripple ? { color: t.ripple } : undefined, ...StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bgPanel },
  body: { flex: 1 },
  center: { position: 'absolute', pointerEvents: 'none', top: 0, right: 0, bottom: 0, left: 0, zIndex: 1, alignItems: 'center', justifyContent: 'center', gap: space['3'], padding: space['6'] },
  muted: { ...t.type.body, color: t.textMuted, textAlign: 'center' },
  bar: { flexDirection: 'row', justifyContent: 'flex-end', paddingHorizontal: t.edge },
  quiet: { justifyContent: 'center', minHeight: t.list.row, paddingHorizontal: space['4'], paddingVertical: space['2'] },
  more: { alignItems: 'center', paddingTop: space['2'] },
  top: { flexDirection: 'row', alignItems: 'center' },
  line: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'flex-start', gap: space['3'], paddingHorizontal: space['4'], paddingVertical: t.list.pad ?? space['2'] },
  pressed: t.ripple ? {} : { backgroundColor: t.bgPressed },
  told: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: space['3'] },
  note: { flexShrink: 1 },
  words: { flex: 1, minWidth: 0 },
  title: { ...t.type.body, color: t.text },
  sub: { ...t.type.detail, color: t.textMuted },
  stale: { ...t.type.detail, color: t.text },
  end: { ...t.type.meta, flexShrink: 0, color: t.textMuted, fontVariant: ['tabular-nums'] },
  moves: { flexDirection: 'row', paddingRight: space['1'] },
  open: { alignItems: 'flex-start', gap: space['2'], paddingLeft: wordsAt(MARK), paddingRight: space['4'], paddingBottom: space['3'] },
  why: { ...t.type.detail, color: t.textMuted },
  said: { ...t.type.detail, color: t.dangerText, paddingLeft: wordsAt(MARK), paddingRight: space['4'], paddingBottom: space['2'] },
}) })
