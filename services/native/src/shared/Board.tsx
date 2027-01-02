/// The Board (ov-1756; ov-1751 §3, board.html), the one screen (ov-2071): one
/// list, grouped in the order you act on it (Needs you, In progress, Up next,
/// Landed today), with Backlog and Done as tabs. React Native primitives, drawn
/// natively on Android and iOS and through react-native-web on the web. Natively
/// each group is the system's own kind of card (group.ts). A row
/// is a status glyph, the ticket's id, its title on up to two lines and its age; the agent's name
/// is the glyph's tooltip. There is no Unread tag, no Mark read and no Refresh:
/// the board keeps itself current.
///
/// - The list draws about a screen of rows, however long the board, and the
///   head of the group you are reading stays at its top.
/// - The first tab's topic holds the groups and its tickets, and hears every
///   change on the board as it happens (glacier-board-link.ts). Another tab
///   is its own topic, read a page at a time as the list nears its end.
/// - A row's age follows the page's clock (sync/clock.ts), and only its cell
///   draws again.
/// - Each row selects its own ticket, so a change draws that row and no
///   other; the list draws again only when a ticket arrives, leaves or
///   changes group.
/// - The keyboard, on the web: J / K (and the arrows) through every row, Enter
///   opens. A touch opens a row.
///
/// In the app's two columns, and on a Mac at any width, the list is a table (`table`, ov-2357, reports/ov-2318): with nothing
/// opened it has the window, and a ticket opened from it covers its right-hand columns. Its width says which columns there
/// are (glacier-core's `boardColumns`), their names are over the rows, and a row is as tall with a ticket open as without,
/// so none moves up or down as one is opened. What a ticket does now is the Plan's line for it, and who is at it the
/// workspace's agents': two topics that only a table reads.
///
/// What differs by platform is the kit the host hands in (`BoardKit`), and the
/// look, as in Needs.tsx. A row's own elements are `box` and `words`
/// (plain.ts): a screen of them is drawn on every switch, in 16 ms.
///
/// With words to search for (the app's header field, ov-2208), the groups and tabs give way to the tickets those
/// find, by key and by title, closed ones included (`search:<workspace>`, every ticket of the board).
///
/// Every word is the core's (R-112): the groups' and tabs' names come with
/// the group entities, the rest in `words`.

import { memo, useCallback, useMemo, useState, type ComponentType, type ReactNode } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native'

import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { keptAt } from '@farcooler/glacier-core/select/kept'
import { boardTabs, boardView, countsView, groupOf, resultOf, sameCounts, sameTabs, type BoardLine } from '@farcooler/glacier-core/select/board'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { agentNames } from '@farcooler/glacier-core/select/agents'
import { boardColumns, boardRowHeight, type BoardColumns } from '@farcooler/glacier-core/select/layout'
import { nowOf } from '@farcooler/glacier-core/select/plan'
import { findTickets, searchable } from '@farcooler/glacier-core/select/search'
import { headOf, MARK, ring } from './group'
import { Nothing } from './Nothing'
import { look } from './look'
import { isLarge } from './large'
import { box, title as titled, words as say } from './plain'
import { Hand } from './hand'
import { Text } from './text'
import { space, useTheme, type Theme } from './theme'
import { useTouch } from './touch'
import { WEB } from './web'

/// The Board's own words, from the core (`glacierBoardWords`).
export interface BoardWords {
  /// The list's accessible name, and the tabs'.
  label: string
  tabs: string
  /// The names over a table's columns.
  columns: Readonly<Record<'key' | 'title' | 'now' | 'agent' | 'since', string>>
  loading: string
  /// What an empty tab says, by tab id.
  emptyTitle: Readonly<Record<string, string>>
  empty: Readonly<Record<string, string>>
  /// The search field's placeholder, and what a search with no result says.
  search: string
  noMatchTitle: string
  noMatch: string
}

export interface BoardListProps {
  /// The list's accessible name.
  label: string
  /// The rows, each a group's head or a ticket.
  lines: readonly BoardLine[]
  row(index: number, active: boolean): ReactNode
  /// Which rows are heads, in order: the one above the first row in view stays at the top.
  heads: readonly number[]
  /// A ticket's height, and a head's.
  rowHeight: number
  headHeight: number
  /// The keyboard's row, by its line.
  activeKey: string | null
  /// Whether a table has a ticket open beside it: as that changes the list is given another width, and its rows keep their height.
  beside?: boolean
  onActive(line: string): void
  /// Enter on the keyboard's row.
  onOpen(index: number): void
  /// The view is near the last row, or doesn't reach it: read on, while there is a `nextPage`.
  onNearEnd?(): void
  nextPage: string | null
  /// Which tab's rows these are, or which search's: `search <words>`.
  tab?: string
  /// What is over the rows and scrolls away with them (`headScrolls`): the page's tabs.
  head?: ReactNode
  /// The tabs are over the list and not in it, so it starts below them and not under the page's header.
  clear?: boolean
}

/// What each platform draws its own way.
export interface BoardKit {
  List: ComponentType<BoardListProps>
  Tabs: ComponentType<{ label: string; items: readonly { id: string; label: string }[]; value: string; onChange(tab: string): void }>
  Glyph: ComponentType<{ status: NonNullable<Entity<'ticket'>['glyph']>; label?: string; tip?: boolean; /** How far its run is, 0 to 1: a table's. */ progress?: number }>
  Loading: ComponentType<{ label: string }>
  /// The symbol over an empty tab's words, where the platform has one there.
  EmptyMark?: ComponentType
  /// The tabs are the list's own first row, not over it: iOS's large title shrinks only over a list that starts at the
  /// page's top (ov-2091). Not a table's, which is there only beside a small title: its columns' names stay over its rows.
  headScrolls?: boolean
  /// What keeps those clear of a header that is drawn over the page.
  Over?: ComponentType<{ children: ReactNode }>
}

export interface BoardProps {
  workspace: string
  /// The screen's name, in the core's words.
  title: string
  words: BoardWords
  kit: BoardKit
  /// The tab showing, by the core's id; null for the first.
  tab: string | null
  onTab(tab: string): void
  onOpen(ticket: string): void
  /// The age of a timestamp, as the row shows it.
  age(ms: number): string
  /// One quiet line under the head, which stays level with the pane's: the terminal asked for is gone (ov-2035).
  said?: string
  /// The page is a phone's width: rows without the id, 48 px on the web.
  narrow?: boolean
  /// The ticket open beside the list, whose row says so (the app's two columns, ov-2216).
  chosen?: string | null
  /// The list is a table: how wide it is to be drawn, until it is laid out and goes by the width it has, and whether a ticket
  /// is open beside it.
  table?: { readonly width: number; readonly beside: boolean }
  /// What the app has over the tabs: the workspace's name.
  above?: ReactNode
  /// What is typed in the app's search field.
  query?: string
}

const CHOSEN = { selected: true }
const isHead = (line: string): boolean => line.startsWith('head:')

/// The most results listed: the list scrolls, and more words narrow them.
const RESULTS = 100
const NO_TICKETS: ReadonlyMap<string, Entity<'ticket'>> = new Map()

/// The lines `query` finds, and the topic they are read from. Nothing is read until something is typed.
function useResults(workspace: string, query: string): { searching: boolean; topicKey: string; results: readonly BoardLine[] } {
  const searching = query.trim() !== ''
  useTopic(searching ? { kind: 'search', workspace } : null)
  const found = useSelector(state => searching ? state.server.found.byId : NO_TICKETS)
  const index = useMemo(() => searchable([...found.values()].filter(ticket => !ticket.workspace || ticket.workspace === workspace)), [found, workspace])
  const results = useMemo(() => {
    const { byKey, byTitle } = findTickets(index, query, RESULTS, true)
    return [...byKey, ...byTitle].map((ticket): BoardLine => `ticket:${ticket.id}`)
  }, [index, query])
  return { searching, topicKey: `search:${workspace}`, results }
}

export function Board(props: BoardProps): ReactNode {
  const { workspace, words, kit } = props
  const { actions, sync } = useGlacier()
  const theme = useTheme()
  const s = stylesFor(theme)
  const touch = useTouch()
  useTopic({ kind: 'board', workspace })
  // Which questions still wait: an answered one's ticket leaves Needs you (ov-2039). The web's frame has it open already.
  useTopic({ kind: 'needs' })
  const tabs = useSelector(boardTabs, sameTabs)
  const first = tabs[0]?.id ?? ''
  const tab = props.tab && tabs.some(each => each.id === props.tab) ? props.tab : first
  // A tab after the first is read in pages, while it shows.
  const paged = tab && tab !== first ? { kind: 'board', workspace, tab } as const : null
  useTopic(paged)
  const { searching, topicKey: searchKey, results } = useResults(workspace, props.query ?? '')
  const grouped = useSelector(useMemo(() => boardView(tab, workspace), [tab, workspace]), sameItems)
  const lines = searching ? results : grouped
  const counts = useSelector(useMemo(() => countsView(tab, workspace), [tab, workspace]), sameCounts)
  const heads = useMemo(() => lines.flatMap((line, i) => isHead(line) ? [i] : []), [lines])
  const list = `board:${tab}`
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  const topicKey = searching ? searchKey : paged ? `board:${workspace}:${tab}` : `board:${workspace}`
  const table = useTable(props.table?.width, theme)
  useTopic(table ? { kind: 'plan', workspace } : null)
  useTopic(table ? { kind: 'agents', workspace } : null)
  const nameOn = useMemo(agentNames, [])
  const heights = useHeights(boardRowHeight(!!props.narrow, touch), theme, !!table)
  // A result says its key even on a phone: it may be what was typed.
  const narrow = !!props.narrow && !searching
  const row = useCallback(
    (i: number, isActive: boolean) => {
      const line = lines[i]
      // A head's count, so that a count changing draws its head and no ticket.
      const count = isHead(line) ? counts[line.slice('head:'.length)] ?? 0 : undefined
      if (table && !isHead(line)) return <TableRow id={line.slice('ticket:'.length)} columns={table.columns} scale={table.scale} nameOn={nameOn} chosen={!!props.chosen && line === `ticket:${props.chosen}`} active={isActive} large={heights.large} age={props.age} onOpen={props.onOpen} kit={kit} s={s} />
      return <BoardRow line={line} chosen={!!props.chosen && line === `ticket:${props.chosen}`} active={isActive} count={count} narrow={narrow} large={heights.large} age={props.age} onOpen={props.onOpen} kit={kit} s={s} />
    },
    [lines, counts, narrow, table?.columns, table?.scale, nameOn, heights.large, props.age, props.onOpen, props.chosen, kit, s],
  )
  // Where the tab's next page starts, once its first has arrived.
  const next = useSelector(state => (paged && state.topics[topicKey]?.status === 'live' ? state.topics[topicKey].more : null))
  const more = useCallback(() => {
    // A page that fails is asked for again on the next scroll.
    if (paged) void sync.older(paged).catch(() => {})
    // The topic stands for itself; `paged` is a new object each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync, workspace, tab, !!paged])

  // A table's head is over the list on every system, so that the names of its columns stay.
  const headScrolls = !!kit.headScrolls && !table
  const names = table && <Names of={words.columns} columns={table.columns} scale={table.scale} height={heights.names} large={heights.large} s={s} />
  const head = searching ? names ?? null : (
    <>
      {props.above}
      <View {...look(s.top, { c: 'g-head g-board-head', data: { drag: true } })}>
        {WEB && <Text {...look(undefined, { role: 'heading', 'aria-level': 1, nativeID: 'g-board-title' })}>{props.title}</Text>}
        {tabs.length > 1 && (
          <kit.Tabs label={words.tabs} items={tabs.map(each => ({ id: each.id, label: each.title }))} value={tab} onChange={props.onTab} />
        )}
      </View>
      {props.said && <Text {...look(s.said, { c: 'g-board-said', role: 'status' })} accessibilityLiveRegion={WEB ? undefined : 'polite'}>{props.said}</Text>}
      {names}
    </>
  )
  const rows = (
    <kit.List
      // Natively a tab starts at its top. The tabs can't be made again as one is pressed, or VoiceOver would lose its
      // place: so where they are in the list it stays, and goes to its top itself.
      key={searching ? 'search' : WEB || kit.headScrolls ? undefined : tab}
      tab={searching ? `search ${props.query}` : tab}
      label={words.label}
      lines={lines}
      heads={heads}
      row={row}
      rowHeight={heights.row}
      beside={props.table?.beside}
      headHeight={WEB ? heights.row : heights.head}
      activeKey={activeKey}
      onActive={key => actions.activate(list, key)}
      onOpen={index => {
        const line = lines[index]
        if (line.startsWith('ticket:')) props.onOpen(line.slice('ticket:'.length))
      }}
      onNearEnd={paged && !searching ? more : undefined}
      nextPage={searching ? null : next}
      head={headScrolls ? head ?? undefined : undefined}
      clear={!headScrolls}
    />
  )
  return (
    <View onLayout={table?.onLayout} {...look(s.screen, { c: 'g-screen g-board g-rn', role: 'region', 'aria-labelledby': 'g-board-title', data: { phone: narrow || undefined } })}>
      {!headScrolls && (kit.Over ? <kit.Over>{head}</kit.Over> : head)}
      <BoardBody topicKey={topicKey} empty={!lines.length} more={!searching && next !== null} title={(searching ? words.noMatchTitle : words.emptyTitle[tab]) ?? ''} line={(searching ? words.noMatch : words.empty[tab]) ?? ''} loading={words.loading} kit={kit} s={s}>
        <Minutes>{rows}</Minutes>
      </BoardBody>
    </View>
  )
}

/// The rows' heights, all known before they are drawn. A row always has room for two lines of its title: at the web's
/// own size, and natively at the person's, where large text has the age on a line under them (large.ts).
/// A table's are one height too, with a ticket open beside it or not (ov-2357): room for a title and a small line under it, or
/// for a small title's two, which at the usual text size is what a finger needs. On a Mac a row is one line.
interface Heights { row: number; head: number; /** Of the row with a table's names. */ names: number; large: boolean }
const useWebHeights = (row: number, _theme: Theme, _table: boolean): Heights => ({ row, head: row, names: 0, large: false })
const useNativeHeights = (row: number, { type, list }: Theme, table: boolean): Heights => {
  const { fontScale } = useWindowDimensions()
  const large = isLarge(fontScale)
  // A head is as the other lists' there too (group.ts): its words, and the space over and under them.
  if (list.pad !== undefined) return { row: list.table, names: list.table, head: Math.ceil(type.group.lineHeight) + space['5'] + space['2'], large }
  const head = Math.max(48, Math.ceil(type.group.lineHeight * fontScale) + 28), names = Math.max(list.table, Math.ceil(type.meta.lineHeight * fontScale) + 8)
  if (table && !large) return { row: Math.max(list.table, Math.ceil(Math.max(type.body.lineHeight + type.meta.lineHeight, 2 * type.detail.lineHeight) * fontScale) + 4) + list.gap, names, head, large }
  const words = 2 * type.body.lineHeight + (large ? type.meta.lineHeight : 0)
  return { row: Math.max(row, Math.ceil(words * fontScale) + 16) + list.gap, names, head, large }
}
const useHeights = WEB ? useWebHeights : useNativeHeights

/// A table's columns, by the width its page has. That is heard only once it is laid out, so until then it is `wide`, as the
/// columns round it have reckoned: a ticket opened or closed draws every row once, with the columns it will have. A Mac's
/// columns are dragged, which only the width it has can say.
function useTable(wide: number | undefined, { list }: Theme): { columns: BoardColumns; scale: number; onLayout(event: LayoutChangeEvent): void } | null {
  const { fontScale } = useWindowDimensions()
  const [has, setHas] = useState<{ of: number; width: number } | null>(null)
  const onLayout = useCallback(({ nativeEvent: { layout: { width } } }: LayoutChangeEvent) => {
    // Hidden, a browser's page has none.
    if (wide !== undefined && width) setHas(was => was?.of === wide && was.width === width ? was : { of: wide, width })
  }, [wide])
  if (wide === undefined) return null
  return { columns: boardColumns(has?.of === wide ? has.width : wide, list.pad !== undefined, fontScale), scale: Math.max(1, fontScale), onLayout }
}

/// The list's box, busy until the tab's topic is live, with the loading rows
/// or the empty note over the list while it has no rows: the list is always
/// there, so focus has its place before the first rows arrive and a page with
/// none is read past. Natively it is the first thing in the box, where iOS
/// looks for what a large title shrinks over. A component of its own, so that the topic going live
/// draws this box and not the list: the list is the same element as before,
/// and React leaves it be (ov-1834).
function BoardBody(props: { topicKey: string; empty: boolean; more: boolean; title: string; line: string; loading: string; kit: BoardKit; s: Styles; children: ReactNode }): ReactNode {
  const { s } = props
  const live = useSelector(state => state.topics[props.topicKey]?.status === 'live')
  // A kept board is drawn, empty or not, before the runner's (ov-2207).
  const kept = useSelector(state => keptAt(state.topics[props.topicKey]?.cursor) !== null)
  // Empty only once there is no more to read.
  const note = !props.empty ? null : (live || kept) && !props.more
    ? <Nothing over mark={props.kit.EmptyMark && <props.kit.EmptyMark />} title={props.title} line={props.line} />
    : <props.kit.Loading label={props.loading} />
  return <View {...look(s.body, { c: 'g-body', 'aria-busy': !live })}>{WEB && note}{props.children}{!WEB && note}</View>
}

/// One line: a group's head, or a ticket that renders when it changes and
/// at no other time. One component for both, with one selector: a row is
/// drawn 34 times for a first paint, so each component and hook in it counts
/// (ov-1834).
const BoardRow = memo(function BoardRow(props: {
  line: BoardLine; active: boolean; chosen: boolean; count?: number; narrow: boolean; large: boolean; age(ms: number): string; onOpen(ticket: string): void; kit: BoardKit; s: Styles
}): ReactNode {
  const { line, s, kit } = props
  const head = isHead(line)
  const id = line.slice(head ? 'head:'.length : 'ticket:'.length)
  const entity = useSelector<Entity<'group'> | Entity<'ticket'> | undefined>(useCallback(head ? groupOf(id) : resultOf(id), [head, id]))
  if (head) {
    const group = entity as Entity<'group'> | undefined
    return box(s.head, { className: 'g-group', 'data-group': id, role: 'presentation' },
      say(s.headText, undefined, group?.title),
      say(s.headCount, { className: 'g-group-count' }, props.count ?? 0))
  }
  const ticket = entity as Entity<'ticket'> | undefined
  if (!ticket) return null
  const open = (): void => props.onOpen(ticket.id)
  // The row's title is the glyph's tooltip already.
  const glyph = ticket.glyph ? <kit.Glyph status={ticket.glyph} label={ticket.detail} tip={!ticket.detail} /> : box(s.noGlyph)
  const title = titled(props.large ? s.titleOwn : s.title, { className: 'ui-row-title' }, ticket.title)
  const age = <Age since={ticket.since} age={props.age} s={s} />
  if (WEB) {
    return box(undefined, {
      className: 'ui-row g-ticket', 'data-ui': 'row', 'data-active': props.active || undefined, 'data-ticket': ticket.key,
      'data-pending': ticket.pending, title: ticket.detail, onClick: open,
    }, glyph, say(undefined, { className: 'ui-row-id' }, ticket.key), title, age)
  }
  return (
    <Pressed ticket={ticket} chosen={props.chosen} active={props.active} onOpen={props.onOpen} s={s}>
      {/* The mark and the age are on the title's first line, however many it has (ov-2223). */}
      {box(s.parts, undefined, glyph,
        !props.narrow && say(s.id, undefined, ticket.key),
        props.large ? box(s.words, undefined, title, age) : title,
        !props.large && age)}
    </Pressed>
  )
})

/// What a row does when it is pressed, and how it looks then, opened and with the keyboard on it.
function Pressed({ ticket, chosen, active, onOpen, s, children }: { ticket: Entity<'ticket'>; chosen: boolean; active: boolean; onOpen(ticket: string): void; s: Styles; children: ReactNode }): ReactNode {
  const open = (): void => onOpen(ticket.id)
  return (
    <Pressable testID={`ticket:${ticket.id}`} onPress={open} android_ripple={s.ripple} accessibilityRole="button" accessibilityHint={ticket.detail} accessibilityState={chosen ? CHOSEN : undefined}
      style={({ pressed }: { pressed: boolean }) => [s.line, ticket.pending && s.pending, chosen && s.chosen, active && s.ring, pressed && s.pressed]}>
      {children}
      <Hand what={{ ticket: ticket.id, key: ticket.key, title: ticket.title }} open={open} />
    </Pressable>
  )
}

/// A ticket's row in a table. With large text a narrow one has its age under the title, as every other list has.
const TableRow = memo(function TableRow({ id, columns, scale, nameOn, chosen, active, large, age, onOpen, kit, s }: {
  id: string; columns: BoardColumns; scale: number; nameOn: ReturnType<typeof agentNames>; chosen: boolean; active: boolean; large: boolean; age(ms: number): string; onOpen(ticket: string): void; kit: BoardKit; s: Styles
}): ReactNode {
  const ticket = useSelector(useMemo(() => resultOf(id), [id]))
  const now = useSelector(useMemo(() => nowOf(id), [id]))
  const agent = useSelector(useMemo(() => nameOn(id), [nameOn, id]))
  if (!ticket) return null
  const { two } = columns, lines = large ? 2 : 1, under = large && two === 'wrap', since = <Age since={ticket.since} age={age} s={s} />
  const small = (words: string | undefined): ReactNode => <Text style={s.cell} numberOfLines={lines}>{words}</Text>
  const title = two === 'wrap' ? titled(large ? s.titleOwn : s.titleSmall, undefined, ticket.title) : <Text style={s.titleOwn} numberOfLines={lines}>{ticket.title}</Text>
  return (
    <Pressed ticket={ticket} chosen={chosen} active={active} onOpen={onOpen} s={s}>
      {box(s.parts, undefined, ticket.glyph ? <kit.Glyph status={ticket.glyph} label={ticket.detail} tip={!ticket.detail} progress={now?.progress} /> : box(s.noGlyph),
        columns.key && box({ width: s.wide.key * scale }, undefined, say(s.id, undefined, ticket.key)),
        box(s.titles, undefined, title, under && since, two === 'said' && say(s.under, undefined, [ticket.key, now?.sub].filter(Boolean).join(' · '))),
        columns.now && box(s.now, undefined, small(now?.sub)),
        columns.agent && box({ width: s.wide.agent * scale }, undefined, small(agent)),
        !under && box([s.since, { width: s.wide.since * scale }], undefined, since))}
    </Pressed>
  )
})

/// The names of the columns on show, each over its own.
function Names({ of, columns, scale, height, large, s }: { of: BoardWords['columns']; columns: BoardColumns; scale: number; height: number; large: boolean; s: Styles }): ReactNode {
  return (
    <View testID="board-columns" style={[s.names, { height }]}>
      <View style={s.noGlyph} />
      {columns.key && <View style={{ width: s.wide.key * scale }}>{say(s.name, undefined, of.key)}</View>}
      <View style={s.titles}>{say(s.name, undefined, of.title)}</View>
      {columns.now && <View style={s.now}>{say(s.name, undefined, of.now)}</View>}
      {columns.agent && <View style={{ width: s.wide.agent * scale }}>{say(s.name, undefined, of.agent)}</View>}
      {!(large && columns.two === 'wrap') && <View style={[s.since, { width: s.wide.since * scale }]}>{say(s.name, undefined, of.since)}</View>}
    </View>
  )
}

/// A row's age, which moves on with the time while its row does not change
/// (on the beat of the `Minutes` around the list).
function Age(props: { since: number; age(ms: number): string; s: Styles }): ReactNode {
  return say(props.s.age, { className: 'ui-row-age' }, useAge(props.age, props.since))
}

type Styles = ReturnType<typeof make>
const cache = new WeakMap<Theme, Styles>()
const stylesFor = (theme: Theme): Styles => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

/// How wide the columns are that don't share what is left: a key, an agent's name and an age, at each one's text size.
const MAC_WIDE = { key: 54, agent: 110, since: 34 }, TOUCH_WIDE = { key: 74, agent: 130, since: 44 }

/// The native look, by the system's own (theme.ts); the web's is glacier.css.
const make = (t: Theme) => ({ ...headOf(t), ring: ring(t), ripple: t.ripple ? { color: t.ripple } : undefined, wide: t.list.pad !== undefined ? MAC_WIDE : TOUCH_WIDE, ...StyleSheet.create({
  screen: { flex: 1, backgroundColor: t.bgPanel },
  top: { paddingHorizontal: t.edge, paddingVertical: space['2'] },
  said: { ...t.type.detail, paddingHorizontal: t.edge, paddingBottom: space['2'], color: t.textMuted },
  body: { flex: 1 },
  // Opaque: the rows pass under the head at the top.
  head: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', gap: space['2'], paddingHorizontal: t.edge + space['4'], paddingBottom: space['2'], backgroundColor: t.bgPanel },
  // In its part of the group's card: all of its height.
  line: { flex: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: space['4'] },
  // The mark is at the top, and the words go on the title's first baseline.
  parts: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: space['3'] },
  pending: { opacity: 0.6 },
  pressed: t.ripple ? {} : { backgroundColor: t.bgPressed },
  chosen: { backgroundColor: t.bgSelected },
  noGlyph: { width: MARK },
  id: { ...t.type.meta, color: t.textFaint, fontVariant: ['tabular-nums'] },
  title: { ...t.type.body, flex: 1, color: t.text },
  words: { flex: 1, minWidth: 0 },
  titleOwn: { ...t.type.body, color: t.text },
  // A table's. Its title has more of what is left than what the ticket does now.
  names: { flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: t.edge + space['4'] },
  name: { ...t.type.meta, color: t.textMuted },
  titles: { flex: 3, minWidth: 0 },
  titleSmall: { ...t.type.detail, color: t.text },
  under: { ...t.type.meta, color: t.textMuted },
  now: { flex: 2, minWidth: 0 },
  cell: { ...t.type.detail, color: t.textMuted },
  since: { alignItems: 'flex-end' },
  age: { ...t.type.meta, color: t.textFaint, fontVariant: ['tabular-nums'] },
}) })
