/// Needs you (ov-1751 §3, ov-1755), the one screen (ov-2005): everything
/// waiting on the owner, oldest first, answered one after another without
/// opening anything. React Native primitives, drawn natively on Android and
/// iOS and through react-native-web on the web.
///
/// - On the web 36 px rows (44 under a finger; 48 on a phone, without the id); natively each group is the system's own
///   kind of card (group.ts). A title has up to two lines. One item is open inline, in a card of its own, with
///   its answers as the platform's own buttons across it, the first the window's one primary.
/// - J / K move the open item, 1–9 press its answers in order, R writes a
///   reply, Enter opens its ticket. An item with a pull request or thread on
///   GitHub links it in a new tab, after its answers and numbered with them;
///   with no answer of its own (a pull request to review) it is the primary,
///   and Enter opens it where there is no ticket. A phone does the same with
///   touch: a tap opens an item, its answers are buttons.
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
/// What differs by platform is the kit the host hands in (`NeedsKit`): the
/// list (the web's VirtualList, with its keyboard and `listbox`; a FlatList
/// natively), the status glyph and the loading rows, and the look. On the web
/// each element carries the classes glacier.css and components.css draw, so
/// the page looks as the rest of Glacier does; natively it takes the
/// system's own look (theme.ts). It reads the store through
/// selectors; it holds no timer and no connection.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentRef, type ComponentType, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react'
import { Linking, Pressable, StyleSheet, TextInput, View, type Text as PlainText } from 'react-native'

import type { Entity, NeedAnswer } from '@farcooler/glacier-core/protocol/messages'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { keptAt } from '@farcooler/glacier-core/select/kept'
import { ageIn, answersOf, groupSize, lineNeed, needLines, needOf, nextOpen, notTakenIn, unsureIn, type CanOpen, type Clock, type NeedsWords } from '@farcooler/glacier-core/select/needs'
import { refusalOf } from '@farcooler/glacier-core/select/thread'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { Action, lastAlone, tip, useAnswerSize, type AnswerSize } from './Action'
import { coded } from './coded'
import { headOf, lineUnder, MARK, partOf, wordsAt, ring } from './group'
import { Nothing } from './Nothing'
import { look, type Web } from './look'
import { useLarge } from './large'
import { Selectable } from './selectable'
import { Text } from './text'
import { space, useTheme, type Theme } from './theme'
import { WEB } from './web'

/// A question's own words, which a Mac selects a part of (ov-2263). The web's are text, which a browser selects.
const Words = WEB ? Text : Selectable
import { Hand } from './hand'
import { MAYBE_SENT } from './words'

const LIST = 'needs'

/// Presses this close together, in ms and px, are one double-click, for a
/// browser or a finger that counts the second as a new click.
const DOUBLE_MS = 500
const DOUBLE_PX = 24

export interface NeedsListProps {
  /// The list's accessible name.
  label: string
  count: number
  /// What the app has over the rows, as their first, and whether the row after it starts with its group's head.
  above?: ReactNode
  headed: boolean
  keyOf(index: number): string
  row(index: number, active: boolean): ReactNode
  /// The keyboard's row, by its key.
  activeKey: string | null
  /// The item open beside the list, where the app has two columns.
  chosen?: string | null
  onActive(key: string): void
  /// Enter on the keyboard's row.
  onOpen(index: number): void
  /// Set by the list: how the screen hands it the keyboard.
  handle: RefObject<NeedsListHandle | null>
}

/// The keyboard, where the platform has one.
export interface NeedsListHandle {
  /// Take the keyboard, unless someone is writing or in a dialog, a menu or the palette.
  claim(): void
  /// Take the keyboard.
  give(): void
  /// Nothing has the keyboard: what had it has just gone.
  idle(): boolean
}

/// What each platform draws its own way.
export interface NeedsKit {
  List: ComponentType<NeedsListProps>
  Glyph: ComponentType<{ status: Entity<'need'>['glyph'] }>
  Loading: ComponentType<{ label: string }>
  /// The symbol over the empty list's words, where the platform has one there.
  EmptyMark?: ComponentType
  /// The notes above the list, clear of a header the page is drawn under (iOS's). There only while there is a note.
  Notes: ComponentType<{ children: ReactNode }>
  /// The app's, round what an open item says (ov-2362): a long one shows its first part, and a way to all of it.
  Long?: ComponentType<{ id: string; children: ReactNode }>
  /// Round its answers, which the page keeps in view: `foot` is them again, for its foot while these are further down.
  Answers?: ComponentType<{ foot: ReactNode; children: ReactNode }>
  /// Where a reply is written, with its Send: the app's message box (ov-2236). Without one it is a plain field over a button.
  Reply?: ComponentType<{ value: string; onChange(value: string): void; label: string; sendLabel: string; onSend(): void; disabled: boolean; box: RefObject<ComponentRef<typeof TextInput> | null> }>
}

export interface NeedsProps {
  words: NeedsWords
  kit: NeedsKit
  /// The host's clock, for the rows' ages.
  clock: Clock
  /// Enter, or the open item's ticket link: the ticket `need.task`, on the runner and workspace the item is from.
  onTicket(need: Entity<'need'>): void
  /// Where that link goes, for a new tab (the web's).
  ticketHref?(need: Entity<'need'>): string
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
  /// Why nothing can be answered now, on a list that isn't the runner's latest (the app's, ov-2207): the answers are off, and say it.
  held?: string | null
  /// The app's (ov-2243): one workspace's list, whose name is over it (`above`), and an item opens on its page and not in
  /// the list. `chosen` is the one open beside it; `alone` says that no question's page is, to say that an answer came back.
  beside?: { workspace: string; above: ReactNode; chosen: string | null; alone: boolean; onChoose(need: string): void }
}

export interface NeedsNote {
  runner: string
  text: string
  /// The button's words (Connect, Reconnect), when there is something to do.
  action?: string
  run?(): void
}

/// Follow a pull request's link as a click on it would: a new tab, with no opener and no referrer.
function follow(link: string): void {
  if (WEB) window.open(link, '_blank', 'noopener,noreferrer')
  else void Linking.openURL(link)
}

export function Needs(props: NeedsProps): ReactNode {
  const { words, kit, beside } = props
  const { actions, store } = useGlacier()
  const s = stylesFor(useTheme())
  useTopic({ kind: 'needs' })
  const workspace = beside?.workspace
  const lines = useSelector(useCallback(state => needLines(state, workspace), [workspace]), sameItems)
  const chosen = useSelector(state => state.ui.active[LIST] ?? null)
  // A kept list is drawn, empty or not, before the runner's (ov-2207).
  const opening = useSelector(state => state.topics.needs?.status !== 'live' && keptAt(state.topics.needs?.cursor) === null)
  // One of its questions may be the orchestrator's: until that is known, a list with no rows isn't one with nothing in it.
  const unsure = useSelector(useMemo(() => workspace ? unsureIn(workspace) : () => false, [workspace]))
  // What this visit last showed open, and its place in the list.
  const held = useRef<{ id: string; at: number } | null>(null)
  const listed = chosen !== null && lines.some(line => lineNeed(line) === chosen)
  // It left without an answer from here: nothing opens in its place by itself.
  const gone = !beside && !listed && held.current !== null && lines.length > 0
  const open = beside ? null : listed ? chosen : gone || !lines.length ? null : lineNeed(lines[0])
  // The row now where it was: where J, K and Enter go on from.
  const near = gone ? lineNeed(lines[Math.min(held.current!.at, lines.length - 1)]) : null
  // The item whose reply field takes the focus as it opens.
  const [replying, setReplying] = useState<string | null>(null)
  // The item whose answer was last refused here, and why, in the store's record of it.
  const [refused, setRefused] = useState<string | null>(null)
  // With no question's page on show, an answer that came back has nowhere else to say so.
  const nothing = !!beside?.alone
  const lost = useSelector(useCallback(state => nothing ? state.ui.refused.find(each => each.need !== undefined && needOf(each.need)(state))?.need ?? null : null, [nothing]))
  const about = beside ? lost : refused
  const refusal = useSelector(useCallback(state => about === null ? undefined : refusalOf(about)(state), [about]))
  const why = refusal && (props.notTaken?.(refusal) || notTakenIn(words)(refusal))
  const back = useSelector(useCallback(state => about === null ? undefined : needOf(about)(state), [about]))
  const list = useRef<NeedsListHandle | null>(null)
  // The open item's reply field, while one is written.
  const field = useRef<ComponentRef<typeof TextInput> | null>(null)
  const goneNote = useRef<ComponentRef<typeof PlainText> | null>(null)
  const body = useRef<ComponentRef<typeof View> | null>(null)

  // When the open item last changed, on the events' own clock.
  const openedAt = useRef(0)
  useLayoutEffect(() => { openedAt.current = performance.now() }, [open])

  const shown = lines.length > 0
  useLayoutEffect(() => { if (shown) list.current?.claim() }, [shown])

  useLayoutEffect(() => {
    if (open !== null) {
      held.current = { id: open, at: lines.findIndex(line => lineNeed(line) === open) }
      actions.activate(LIST, open)
    } else if (!lines.length) held.current = null
  }, [open, lines, actions])

  // The focus was in the item that left: the list takes it. Not from a reply,
  // whose next keys are still words: there the note does, and they press nothing.
  useLayoutEffect(() => {
    if (!gone || !list.current?.idle()) return
    const wrote = store.read().ui.replies[held.current!.id] !== undefined
    if (wrote) (goneNote.current as unknown as HTMLElement | null)?.focus()
    else list.current.give()
  }, [gone, store])

  const show = useCallback((id: string): void => {
    setReplying(null)
    actions.activate(LIST, id)
    beside?.onChoose(id)
  }, [actions, beside])

  const reply = useCallback((id: string): void => {
    if (field.current) return field.current.focus()
    actions.reply(id, store.read().ui.replies[id] ?? '')
    setReplying(id)
  }, [actions, store])

  const answer = useCallback((need: Entity<'need'>, press: NeedAnswer['press']): void => {
    if (press.how === 'open') return props.onTerminal(press.terminal)
    if (press.how === 'changes') return props.onChanges(need)
    if (props.held) return
    const next = nextOpen(needLines(store.read()), need.id)
    if (next) actions.activate(LIST, next)
    // Nothing is left to read: what comes next opens, as on a first visit.
    else held.current = null
    setReplying(null)
    setRefused(null)
    list.current?.give()
    // Refused, it is back in the list. The item opened since stays open, since
    // the next key is meant for that one: the note leads back.
    void actions.answer(need.id, press).then(ok => { if (!ok) setRefused(need.id) })
  }, [actions, store, props.onTerminal, props.onChanges, props.held])

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || !open) return
    if ((event.target as HTMLElement).closest('textarea, input')) return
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
        if (need.link && n === offered.length + 1) { event.preventDefault(); follow(need.link) }
        return
      }
      event.preventDefault()
      answer(need, chosenAnswer.press)
    } else if ((event.key === 'r' || event.key === 'R') && need.reply && !event.shiftKey) {
      event.preventDefault()
      reply(need.id)
    }
  }

  // The run of presses in one place that the last press belongs to, and
  // whether that press is dropped. Captured on the list's box, before any
  // button in it hears the press (react-native-web passes no capture handler).
  useEffect(() => {
    const node = body.current as unknown as HTMLElement | null
    if (!WEB || !node) return
    const run = { start: 0, at: 0, x: 0, y: 0, drop: false }
    const down = (event: globalThis.MouseEvent): void => {
      const again = event.detail > 1 || (event.timeStamp - run.at < DOUBLE_MS && Math.hypot(event.clientX - run.x, event.clientY - run.y) < DOUBLE_PX)
      const start = again ? run.start : event.timeStamp
      Object.assign(run, { start, at: event.timeStamp, x: event.clientX, y: event.clientY, drop: again && openedAt.current >= start })
      // The focus stays on the list, not on a button of the item that just opened.
      if (run.drop) event.preventDefault()
    }
    const click = (event: globalThis.MouseEvent): void => {
      // A click with no press (a key, a screen reader) has no detail and is never dropped.
      if (!event.detail || !run.drop) return
      event.preventDefault()
      event.stopPropagation()
    }
    node.addEventListener('mousedown', down, true)
    node.addEventListener('click', click, true)
    return () => {
      node.removeEventListener('mousedown', down, true)
      node.removeEventListener('click', click, true)
    }
  }, [])

  const keyOf = useCallback((i: number) => lineNeed(lines[i]), [lines])
  const row = useCallback((i: number, active: boolean) => {
    const line = lines[i]
    const id = lineNeed(line)
    return (
      <NeedRow id={id} {...partFor(lines, i, open)} active={active} chosen={beside?.chosen === id} head={line.startsWith('^')} workspace={workspace} open={id === open} words={words} kit={kit} clock={props.clock} canOpen={props.canOpen}
        replying={replying === id} field={field} held={props.held} onAnswer={answer} onReply={() => reply(id)}
        onCancelReply={() => { setReplying(null); actions.reply(id, null); list.current?.give() }}
        onTicket={props.onTicket} ticketHref={props.ticketHref} onChoose={() => show(id)} />
    )
  }, [lines, open, workspace, beside?.chosen, words, kit, props.clock, props.canOpen, props.held, replying, answer, reply, show, props.onTicket, props.ticketHref, actions])

  return (
    <View {...look(s.screen, { c: 'g-screen g-needs g-rn', role: 'region', 'aria-labelledby': 'g-needs-title' })}>
      {WEB && (
        <View {...look(undefined, { c: 'g-head' })}>
          <Text {...look(undefined, { role: 'heading', 'aria-level': 1, nativeID: 'g-needs-title' })}>{words.title}</Text>
        </View>
      )}
      {(why || gone || !!props.notes?.length) && <kit.Notes>
        {why && (
          <View {...look(s.note, { c: 'g-needs-note', role: 'status' })} accessibilityLiveRegion={WEB ? undefined : 'polite'}>
            <Text {...look(s.noteText)}>{why}</Text>
            {back && back.id !== open && (
              <Action variant="ghost" data={{ back: back.id }} label={back.title} onPress={() => {
                show(back.id)
                // Its words are waiting in the field: go on writing.
                if (store.read().ui.replies[back.id] !== undefined) setReplying(back.id)
                else list.current?.give()
              }} />
            )}
          </View>
        )}
        {gone && <Text ref={goneNote} {...look([s.note, s.noteText], { c: 'g-needs-gone', role: 'status', tabIndex: -1 })}>{words.gone}</Text>}
        {props.notes?.map(note => (
          <View key={note.runner} {...look(s.note, { c: 'g-needs-runner', role: 'status', data: { runner: note.runner } })}>
            {/* The text a span of its own, as the web's note had it: a Text in a Text. */}
            <Text {...look(s.noteText)}><Text>{note.text}</Text></Text>
            {note.action && note.run && <Action variant="ghost" label={note.action} onPress={note.run} />}
          </View>
        ))}
      </kit.Notes>}
      <View ref={body} {...look(s.body, { c: 'g-body', 'aria-busy': opening, onKeyDown })}>
        <Keys text={words.keys} target={body} />
        {(opening || unsure) && !lines.length ? <kit.Loading label={words.opening} />
          : !lines.length ? (<>
            {beside && <kit.Notes>{beside.above}</kit.Notes>}
            <View {...look(s.center, { c: 'g-needs-empty' })}>
              <Nothing mark={kit.EmptyMark && <kit.EmptyMark />} title={words.emptyTitle} line={words.empty} />
            </View>
          </>          ) : (
            <kit.List
              label={words.label}
              above={beside?.above}
              headed={lines[0].startsWith('^')}
              handle={list}
              count={lines.length}
              keyOf={keyOf}
              row={row}
              activeKey={open ?? near}
              chosen={beside?.chosen}
              onActive={key => show(near ?? key)}
              onOpen={index => {
                if (near !== null) return show(near)
                const need = store.read().server.need.byId.get(lineNeed(lines[index]))
                if (need?.task) props.onTicket(need)
                // No ticket: its pull request is where it goes on.
                else if (need?.link && lineNeed(lines[index]) === open) follow(need.link)
              }}
            />
          )}
      </View>
    </View>
  )
}

/// The list's keys as its box's tooltip.
function Keys({ text, target }: { text: string; target: RefObject<ComponentRef<typeof View> | null> }): null {
  useLayoutEffect(() => tip(text)(target.current), [text, target])
  return null
}

/// Where an item is in its group's card, natively. The open one is a card of its own, so the card starts again after it.
/// The web's rows have no card, and nothing here for one to draw again for.
function partFor(lines: readonly string[], i: number, open: string | null): { first?: boolean; last?: boolean } {
  if (WEB) return {}
  const is = lineNeed(lines[i]) === open
  const starts = i === 0 || lines[i].startsWith('^')
  const ends = i === lines.length - 1 || lines[i + 1].startsWith('^')
  return { first: is || starts || lineNeed(lines[i - 1]) === open, last: is || ends || lineNeed(lines[i + 1]) === open }
}

interface RowProps {
  id: string
  /// It is the first, or the last, in its card.
  first?: boolean
  last?: boolean
  /// The list's cursor is on it: its line wears the ring and the fill.
  active: boolean
  /// Its group's head goes above it.
  head: boolean
  /// Whose list it is in, where that is one workspace's.
  workspace?: string
  open: boolean
  /// It is open beside the list.
  chosen?: boolean
  replying: boolean
  words: NeedsWords
  kit: NeedsKit
  clock: Clock
  canOpen: CanOpen
  held?: string | null
  field: RefObject<ComponentRef<typeof TextInput> | null>
  onAnswer(need: Entity<'need'>, press: NeedAnswer['press']): void
  onReply(): void
  onCancelReply(): void
  onTicket(need: Entity<'need'>): void
  ticketHref?(need: Entity<'need'>): string
  /// Undefined where the item has a page to itself.
  onChoose?(): void
}

/// One item: renders when it changes, opens, or closes, and at no other time.
const NeedRow = memo(function NeedRow(props: RowProps): ReactNode {
  const need = useSelector(useCallback(needOf(props.id), [props.id]))
  const t = useTheme()
  const s = stylesFor(t)
  const large = useLarge()
  if (!need) return null
  const words = (
    <>
      <Text {...look(props.open ? s.openTitle : s.title, { c: 'g-title' })} numberOfLines={props.open || large || WEB ? undefined : 2}>{coded(need.title, t)}</Text>
      {need.meta && <Text {...look(s.meta, { c: 'g-need-meta' })}>{need.meta}</Text>}
    </>
  )
  const age = <Age ages={props.words.ages} since={need.since} clock={props.clock} s={s} />
  const parts = WEB ? (
    <>
      <props.kit.Glyph status={need.glyph} />
      <Text {...look(undefined, { c: 'g-key' })}>{need.key}</Text>
      {words}
      {age}
    </>
  ) : (
    // The dot and the age are on the title's first line, however many it has.
    <View style={s.parts}>
      <props.kit.Glyph status={need.glyph} />
      <View style={s.told}>
        <View style={s.words}>{words}{large && age}</View>
        {!large && age}
      </View>
    </View>
  )
  // On the web the list has the keyboard, so a line is no button of its own.
  const line = WEB
    ? <View {...look(undefined, { c: 'g-need-line', data: { active: props.active || undefined, pending: need.pending }, onClick: props.onChoose })}>{parts}</View>
    : !props.onChoose ? <View style={[s.line, need.pending && s.pending]}>{parts}</View> : <Pressable onPress={props.onChoose} android_ripple={s.ripple} accessibilityRole="button" accessibilityState={props.chosen ? { selected: true } : { expanded: props.open }}
      style={({ pressed }: { pressed: boolean }) => [s.line, need.pending && s.pending, props.chosen && s.chosen, props.active && ring(t), pressed && !props.open && s.pressed]}>
      {parts}
      <Hand what={{ ticket: need.task ?? undefined, key: need.ticket ?? undefined, title: need.ticketTitle || need.title }} open={props.onChoose} />
    </Pressable>
  return (
    <View {...look(undefined, { c: 'g-need', data: { open: props.open || undefined, need: need.id, ticket: need.ticket } })}>
      {props.head && <GroupHead group={need.group} workspace={props.workspace} title={need.groupTitle} s={s} />}
      {props.open ? (
        <View {...look([partOf(t, true, true), s.card, !props.head && s.clear], { c: 'g-need-card' })}>
          <OpenItem need={need} line={line} {...props} />
        </View>
      ) : WEB ? line : <View style={partOf(t, !!props.first, !!props.last)}>{line}<Under style={lineUnder(t, !!props.last)} /></View>}
    </View>
  )
})

export interface NeedItemProps extends Omit<NeedsProps, 'notes' | 'beside' | 'ticketHref'> {
  id: string
  /// Its reply is begun, and is what the person came to write.
  replies?: boolean
  /// Another question, whose answer came back.
  onOpen(need: string): void
}

/// One item on a page (the app's, ov-2216): what an open row has in the list. What is open once it is answered is the
/// app's navigation's to say; refused, it is back in the list, and says why over its own answers.
export function NeedItem(props: NeedItemProps): ReactNode {
  const { id, words, kit } = props
  const { actions, store } = useGlacier()
  const s = stylesFor(useTheme())
  useTopic({ kind: 'needs' })
  const there = useSelector(useCallback(state => needOf(id)(state) !== undefined, [id]))
  const reading = useSelector(state => state.topics.needs?.status !== 'live' && keptAt(state.topics.needs?.cursor) === null)
  const [replying, setReplying] = useState(!!props.replies)
  const field = useRef<ComponentRef<typeof TextInput> | null>(null)
  // The one answered last may have come back, while the next is on show.
  const [answered, setAnswered] = useState<string | null>(null)
  const refusal = useSelector(useCallback(state => refusalOf(id)(state) ?? (answered === null ? undefined : refusalOf(answered)(state)), [id, answered]))
  const why = refusal && (props.notTaken?.(refusal) || notTakenIn(words)(refusal))
  const back = useSelector(useCallback(state => answered === null || answered === id || !refusalOf(answered)(state) ? undefined : needOf(answered)(state), [answered, id]))
  const answer = (need: Entity<'need'>, press: NeedAnswer['press']): void => {
    if (press.how === 'open') return props.onTerminal(press.terminal)
    if (press.how === 'changes') return props.onChanges(need)
    if (props.held) return
    setAnswered(id)
    setReplying(false)
    void actions.answer(id, press)
  }
  if (!there) return <View {...look([s.screen, s.center])}>{reading ? <kit.Loading label={words.opening} /> : <View accessibilityLiveRegion="polite"><Nothing mark={kit.EmptyMark && <kit.EmptyMark />} title={words.goneTitle} line={words.gone} /></View>}</View>
  return (
    <View testID="need-page">
      {why && (
        <View {...look([s.note, s.whyNot])} accessibilityLiveRegion="polite">
          <Text {...look(s.noteText)}>{why}</Text>
          {back && <Action variant="ghost" label={back.title} onPress={() => props.onOpen(back.id)} />}
        </View>
      )}
      <NeedRow key={id} id={id} active={false} head={false} open words={words} kit={kit} clock={props.clock} canOpen={props.canOpen} replying={replying} field={field} held={props.held}
        onAnswer={answer} onReply={() => { actions.reply(id, store.read().ui.replies[id] ?? ''); setReplying(true) }} onCancelReply={() => { setReplying(false); actions.reply(id, null) }}
        onTicket={props.onTicket} />
    </View>
  )
}

const Under = ({ style }: { style: object | null }): ReactNode => style && <View style={style} />

/// An item's age. It reads the clock itself, so a tick draws the ages whose
/// words changed and no row.
function Age({ ages, since, clock, s }: { ages: NeedsWords['ages']; since: number; clock: Clock; s: Styles }): ReactNode {
  return <Text {...look(s.age, { c: 'g-age' })}>{useSyncExternalStore(clock.subscribe, () => ageIn(ages, since, clock.read()))}</Text>
}

function GroupHead(props: { group: string; workspace?: string; title: string; s: Styles }): ReactNode {
  const size = useSelector(useMemo(() => groupSize(props.group, props.workspace), [props.group, props.workspace]))
  return (
    <View {...look(props.s.head, { c: 'g-need-head', role: 'presentation' })}>
      <Text {...look(props.s.headText)}>{props.title}</Text>
      <Text {...look(props.s.headCount, { c: 'g-need-count' })}>{size}</Text>
    </View>
  )
}

/// The open item: what it is and the ticket it is on, its whole text, and its
/// answers, the recommended one filled. A key or click inside it stays inside
/// it: Enter on a button presses the button, not the list's Enter.
///
/// The app's is two parts: what it says, its line among it, which a page may show the start of; and what is pressed.
function OpenItem(props: RowProps & { need: Entity<'need'>; line: ReactNode }): ReactNode {
  const { need, line, words, kit } = props
  const Long = kit.Long ?? Plain, Answers = kit.Answers ?? Plain
  const { actions } = useGlacier()
  const theme = useTheme()
  const s = stylesFor(theme)
  // Kept in the store, so they outlast this row: undefined is no reply being written.
  const text = useSelector(useCallback(state => state.ui.replies[need.id], [need.id]))
  const writing = text !== undefined
  // A reply the app never heard the end of (ov-2209). The web keeps none past a reload, and says nothing of it.
  const unsure = useSelector(useCallback(state => state.ui.replyMarks[need.id] === 'unsure', [need.id]))
  const field = props.field
  useLayoutEffect(() => {
    const node = field.current
    if (!props.replying || !writing || !node) return
    node.focus()
    if (WEB) {
      const area = node as unknown as HTMLTextAreaElement
      area.setSelectionRange(area.value.length, area.value.length)
    }
  }, [props.replying, writing, field])
  // The key that opened the reply may still be down: what it repeats isn't the reply's.
  const held = useRef(true)
  // Answers that send are off on an old list, and say why. The room for that stays once it was said, so that
  // nothing under it moves as the list comes up to date.
  const why = useRef<string | null>(null)
  if (props.held) why.current = props.held
  const off = (press: NeedAnswer['press']): boolean => !!props.held && press.how !== 'open' && press.how !== 'changes'
  const send = (): void => {
    const body = text?.trim()
    if (!body || !need.reply || props.held) return
    props.onAnswer(need, { how: 'decide', task: need.reply.task, body })
  }
  const offered = answersOf(need, props.canOpen)
  const labels = writing ? [...(kit.Reply ? [] : [words.send]), words.cancel] : [...offered.map(a => a.title), ...(need.link ? [words.onGitHub] : []), ...(need.reply ? [words.reply] : [])]
  const size = useAnswerSize(labels)
  const paragraphs = need.body.split(/\n\s*\n/).filter(p => p.trim())
  const href = need.task && need.ticket ? props.ticketHref?.(need) : undefined
  const said = (
    <>
      <Text {...look(s.about, { c: 'g-need-about', role: 'paragraph' })}>
        {need.about}
        {need.task && need.ticket && <>{' '}<Text ref={tip(words.openTicket)} {...look(s.ref, {
          c: 'g-need-ref', href,
          onClick: (event: MouseEvent) => {
            // ⌘ or Ctrl opens it in a new tab, as any link.
            if (event.metaKey || event.ctrlKey || event.shiftKey) return
            event.preventDefault()
            props.onTicket(need)
          },
        })} onPress={WEB ? undefined : () => props.onTicket(need)}>
          {need.ticket}{need.ticketTitle ? ` · ${need.ticketTitle}` : ''}
        </Text></>}
      </Text>
      {paragraphs.map((paragraph, i) => <Words key={i} {...look(s.text, { c: 'g-need-text', role: 'paragraph' })}>{coded(paragraph, theme)}</Words>)}
    </>
  )
  const press = (answer: NeedAnswer, i: number, as: AnswerSize): ReactNode => (
    <Action key={answer.id} variant={answer.primary ? 'primary' : 'secondary'} destructive={answer.destructive} label={answer.title}
      disabled={off(answer.press)} hint={off(answer.press) ? props.held! : undefined}
      shortcut={i < 9 ? String(i + 1) : undefined} answer={as} onPress={() => props.onAnswer(need, answer.press)} />
  )
  const gitHub = (as: AnswerSize): ReactNode => need.link && <GitHub link={need.link} primary={!offered.some(a => a.primary)} shortcut={offered.length < 9 ? String(offered.length + 1) : undefined} words={words} size={as} />
  const whyOff = why.current !== null && (writing || offered.some(a => a.press.how !== 'open' && a.press.how !== 'changes')) &&
    <Text testID="need-held" {...look([s.meta, !props.held && s.unsaid])} accessibilityElementsHidden={!props.held} importantForAccessibility={props.held ? 'auto' : 'no-hide-descendants'}>{why.current}</Text>
  const pressed = writing && need.reply ? (
    <>
      <View {...look(s.reply, { c: 'g-need-reply' })}>
        {!WEB && unsure && <Text {...look(s.noteText)} accessibilityRole="alert">{MAYBE_SENT}</Text>}
        {kit.Reply ? <kit.Reply value={text} onChange={value => actions.reply(need.id, value)} label={words.replyLabel} sendLabel={words.send} onSend={send} disabled={!!props.held} box={field} /> : <TextInput ref={field} multiline numberOfLines={2} value={text} placeholder={words.replyLabel} accessibilityLabel={words.replyLabel}
          onChangeText={(value: string) => actions.reply(need.id, value)}
          {...look(s.field)}
          {...(WEB ? {
            // react-native-web keeps a field's keys in it, and hands them here as the browser's.
            onKeyPress: (event: KeyboardEvent) => {
              if (event.repeat && held.current) return event.preventDefault()
              held.current = false
              if (event.key === 'Escape') { event.preventDefault(); props.onCancelReply() }
              else if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); send() }
            },
          } as object : { placeholderTextColor: theme.placeholder })} />}
        <View {...look(s.answers, { c: 'g-need-answers' })}>
          {!kit.Reply && <Action variant="primary" label={words.send} disabled={!text.trim() || !!props.held} hint={props.held ?? undefined} answer={size} onPress={send} />}
          <Action variant="ghost" label={words.cancel} answer={size} onPress={props.onCancelReply} />
        </View>
      </View>
      {whyOff}
    </>
  ) : (
    <Answers foot={(offered.length > 0 || !!need.link) && (
      <>
        {/* Two to a line whatever they say: there they take room from what is read. */}
        <View style={s.answers}>{offered.length ? offered.map((answer, i) => press(answer, i, 'half')) : gitHub('half')}</View>
        {props.held && offered.some(a => off(a.press)) && <Text style={s.meta}>{props.held}</Text>}
      </>
    )}>
      <View {...look([s.answers, !!need.reply && lastAlone(labels.length, size) && s.endsQuiet], { c: 'g-need-answers' })}>
        {offered.map((answer, i) => press(answer, i, size))}
        {gitHub(size)}
        {need.reply && <Action variant="ghost" label={words.reply} shortcut="R" answer={size} onPress={props.onReply} />}
      </View>
      {whyOff}
    </Answers>
  )
  if (!WEB) return (
    <>
      <Long id={need.id}>{line}<View style={s.open}>{said}</View></Long>
      <View style={[s.open, s.under]}>{pressed}</View>
    </>
  )
  return (
    <>
      {line}
      <View {...look(undefined, { c: 'g-need-body', onKeyDown: (event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') event.stopPropagation() } })}>{said}{pressed}</View>
    </>
  )
}
const Plain = ({ children }: { children: ReactNode }): ReactNode => children

/// The item's pull request or thread: a link, in a new tab, with no opener and no referrer.
function GitHub(props: { link: string; primary: boolean; shortcut?: string; words: NeedsWords; size: AnswerSize }): ReactNode {
  if (!WEB) return <Action variant={props.primary ? 'primary' : 'secondary'} label={props.words.onGitHub} link answer={props.size} onPress={() => follow(props.link)} />
  return (
    <Text ref={tip(props.shortcut)} {...look(undefined, {
      c: 'ui-button', href: props.link, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' }, 'aria-keyshortcuts': props.shortcut,
      data: { ui: 'button', variant: props.primary ? 'primary' : 'secondary', link: '' },
    })}>
      <Text {...look(undefined, { c: 'ui-button-label' })}>{props.words.onGitHub}</Text>
    </Text>
  )
}

/// Where a row's words start, from where its mark does.
const UNDER = wordsAt(MARK) - space['4']

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

/// The native look, by the system's own (theme.ts); the web's is glacier.css.
const make = (t: Theme) => ({
  ...headOf(t),
  ripple: t.ripple ? { color: t.ripple } : undefined,
  ...StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bgPanel },
  body: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: space['3'], padding: space['6'] },
  note: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space['2'], backgroundColor: t.bgCard, marginHorizontal: t.edge, marginTop: space['2'], borderRadius: t.radius.group, overflow: 'hidden', paddingHorizontal: space['4'], paddingVertical: space['2'] },
  whyNot: { marginTop: 0, marginBottom: space['3'] },
  noteText: { ...t.type.detail, flexShrink: 1, color: t.text },
  line: { minHeight: t.list.row, paddingVertical: t.list.pad ?? space['2'], flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: space['4'] },
  pending: { opacity: 0.6 },
  pressed: t.ripple ? {} : { backgroundColor: t.bgPressed },
  chosen: { backgroundColor: t.bgSelected },
  parts: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: space['3'] },
  told: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: space['3'] },
  words: { flex: 1, minWidth: 0 },
  title: { ...t.type.body, color: t.text },
  openTitle: { ...t.type.heading, color: t.text },
  meta: { ...t.type.meta, color: t.textMuted },
  unsaid: { opacity: 0 },
  age: { ...t.type.meta, color: t.textFaint, fontVariant: ['tabular-nums'] },
  // Clear of the card after it, and of one before it.
  clear: { marginTop: space['3'] },
  card: { marginBottom: space['3'], paddingTop: space['1'], paddingBottom: space['4'] },
  open: { gap: space['3'], paddingHorizontal: space['4'] },
  // As far under the words as they are from each other.
  under: { paddingTop: space['3'] },
  // Under the title, on its edge. The answers have the card's width.
  about: { ...t.type.detail, paddingLeft: UNDER, color: t.textMuted },
  ref: { color: t.accentText, textDecorationLine: t.ripple ? 'underline' : 'none' },
  text: { ...t.type.body, paddingLeft: UNDER, color: t.text },
  endsQuiet: { marginBottom: -space['3'] },
  reply: { gap: space['2'] },
  field: { minHeight: 96, borderWidth: StyleSheet.hairlineWidth, borderRadius: t.radius.field, padding: space['3'], fontSize: t.type.body.fontSize, textAlignVertical: 'top', color: t.text, borderColor: t.controlEdge, backgroundColor: t.fill },
  // As wide as the card's words: the last ends where its age does.
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: space['2'], paddingTop: space['1'], width: '100%' },
}) })
