/// The Board (ov-1756; ov-1751 §3, board.html): one list, grouped in the
/// order you act on it (Needs you, In progress, Up next, Landed today), with
/// Backlog and Done as tabs. A row is a status glyph, the ticket's id, its
/// title and its age; the agent's name is the glyph's tooltip. There is no
/// Unread tag, no Mark read and no Refresh: the board keeps itself current.
///
/// - The list is VirtualList: about a screen of rows is in the DOM, however
///   long the board.
/// - The first tab's topic holds the groups and its tickets, and hears every
///   change on the board as it happens (glacier-board-link.ts). Another tab
///   is its own topic, read a page at a time as the list nears its end.
/// - A row's age follows the page's clock (sync/clock.ts), and only its cell
///   draws again.
/// - Each row selects its own ticket, so a change draws that row and no
///   other; the list draws again only when a ticket arrives, leaves or
///   changes group.
/// - The keyboard: J / K (and the arrows) through every row, Enter opens.
///
/// Every word is the core's (R-112): the groups' and tabs' names come with
/// the group entities, the rest in `words`.

import { memo, useCallback, useMemo, type ReactNode } from 'react'

import { EmptyState, Skeleton, StatusGlyph, Tabs } from '../../ui'
import { VirtualList } from '../components/list/VirtualList'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { boardTabs, boardView, countsView, groupOf, sameCounts, sameTabs, ticketOf, type BoardLine } from '@farcooler/glacier-core/select/board'
import { Minutes, useAge } from '@farcooler/glacier-core/select/clock'
import { rowHeight } from '@farcooler/glacier-core/select/layout'
import { useTouch } from '@farcooler/screens/touch'
import { sameItems, useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'

/// The Board's own words, from the core (`glacierBoardWords`).
export interface BoardWords {
  /// The list's accessible name, and the tabs'.
  label: string
  tabs: string
  loading: string
  /// What an empty tab says, by tab id.
  empty: Readonly<Record<string, string>>
}

export interface BoardProps {
  workspace: string
  /// The screen's name, in the core's words.
  title: string
  words: BoardWords
  /// The tab showing, by the core's id; null for the first.
  tab: string | null
  onTab(tab: string): void
  onOpen(ticket: string): void
  /// The age of a timestamp, as the row shows it.
  age(ms: number): string
  /// One quiet line under the head, which stays level with the pane's: the terminal asked for is gone (ov-2035).
  said?: string
  /// The page is a phone's width: 48 px rows, without the id.
  narrow?: boolean
}

export function Board(props: BoardProps): ReactNode {
  const { workspace, words } = props
  const { actions, sync } = useGlacier()
  const touch = useTouch()
  useTopic({ kind: 'board', workspace })
  const tabs = useSelector(boardTabs, sameTabs)
  const first = tabs[0]?.id ?? ''
  const tab = props.tab && tabs.some(each => each.id === props.tab) ? props.tab : first
  // A tab after the first is read in pages, while it shows.
  const paged = tab && tab !== first ? { kind: 'board', workspace, tab } as const : null
  useTopic(paged)
  const lines = useSelector(useMemo(() => boardView(tab, workspace), [tab, workspace]), sameItems)
  const counts = useSelector(useMemo(() => countsView(tab, workspace), [tab, workspace]), sameCounts)
  const list = `board:${tab}`
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  const topicKey = paged ? `board:${workspace}:${tab}` : `board:${workspace}`
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const row = useCallback(
    (i: number, isActive: boolean) => {
      const line = lines[i]
      // A head's count, so that a count changing draws its head and no ticket.
      const count = line.startsWith('head:') ? counts[line.slice('head:'.length)] ?? 0 : undefined
      return <BoardRow line={line} active={isActive} count={count} age={props.age} onOpen={props.onOpen} />
    },
    [lines, counts, props.age, props.onOpen],
  )
  // Where the tab's next page starts, once its first has arrived.
  const next = useSelector(state => (paged && state.topics[topicKey]?.status === 'live' ? state.topics[topicKey].more : null))
  const more = useCallback(() => {
    // A page that fails is asked for again on the next scroll.
    if (paged) void sync.older(paged).catch(() => {})
    // The topic stands for itself; `paged` is a new object each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync, workspace, tab, !!paged])

  // The list is always there, so focus has its place before the first rows arrive.
  const listbox = (
    <VirtualList
      label={words.label}
      idPrefix="g-board"
      entry
      count={lines.length}
      keyOf={keyOf}
      row={row}
      rowHeight={rowHeight(!!props.narrow, touch)}
      activeKey={activeKey}
      onActive={key => actions.activate(list, key)}
      onOpen={index => {
        const line = lines[index]
        if (line.startsWith('ticket:')) props.onOpen(line.slice('ticket:'.length))
      }}
      onNearEnd={paged ? more : undefined}
      nextPage={next}
    />
  )
  return (
    <section className="g-screen g-board" data-phone={props.narrow || undefined} aria-labelledby="g-board-title">
      <header className="g-head g-board-head" data-drag>
        <h1 id="g-board-title">{props.title}</h1>
        {tabs.length > 1 && (
          <Tabs label={words.tabs} items={tabs.map(each => ({ id: each.id, label: each.title }))} value={tab} onChange={props.onTab} />
        )}
      </header>
      {props.said && <p className="g-board-said" role="status">{props.said}</p>}
      <BoardBody topicKey={topicKey} empty={!lines.length} more={next !== null} emptyTitle={words.empty[tab] ?? ''} loading={words.loading}>
        <Minutes>{listbox}</Minutes>
      </BoardBody>
    </section>
  )
}

/// The list's box, busy until the tab's topic is live, with the loading rows
/// or the empty note over the list while it has no rows. A component of its
/// own, so that the topic going live draws this box and not the list: the list
/// is the same element as before, and React leaves it be (ov-1834).
function BoardBody(props: { topicKey: string; empty: boolean; more: boolean; emptyTitle: string; loading: string; children: ReactNode }): ReactNode {
  const live = useSelector(state => state.topics[props.topicKey]?.status === 'live')
  // Empty only once there is no more to read.
  const note = !props.empty ? null : live && !props.more ? <EmptyState title={props.emptyTitle} /> : <Skeleton rows={8} label={props.loading} />
  return <div className="g-body" aria-busy={!live}>{note}{props.children}</div>
}

/// One line: a group's head, or a ticket that renders when it changes and
/// at no other time. One component for both, with one selector: a row is
/// drawn 34 times for a first paint, so each component and hook in it counts
/// (ov-1834).
const BoardRow = memo(function BoardRow(props: {
  line: BoardLine; active: boolean; count?: number; age(ms: number): string; onOpen(ticket: string): void
}): ReactNode {
  const { line } = props
  const head = line.startsWith('head:')
  const id = line.slice(head ? 'head:'.length : 'ticket:'.length)
  const entity = useSelector<Entity<'group'> | Entity<'ticket'> | undefined>(useCallback(head ? groupOf(id) : ticketOf(id), [head, id]))
  if (head) {
    const group = entity as Entity<'group'> | undefined
    return (
      <div className="g-group" data-group={id} role="presentation">
        <span>{group?.title}</span>
        <span className="g-group-count">{props.count ?? 0}</span>
      </div>
    )
  }
  const ticket = entity as Entity<'ticket'> | undefined
  if (!ticket) return null
  return (
    <div className="ui-row g-ticket" data-ui="row" data-active={props.active || undefined} data-ticket={ticket.key}
      data-pending={ticket.pending} title={ticket.detail} onClick={() => props.onOpen(ticket.id)}>
      {/* The row's title is the glyph's tooltip already. */}
      {ticket.glyph ? <StatusGlyph status={ticket.glyph} label={ticket.detail} tip={!ticket.detail} /> : <span />}
      <span className="ui-row-id">{ticket.key}</span>
      <span className="ui-row-title">{ticket.title}</span>
      <Age since={ticket.since} age={props.age} />
    </div>
  )
})

/// A row's age, which moves on with the time while its row does not change
/// (on the beat of the `Minutes` around the list).
function Age(props: { since: number; age(ms: number): string }): ReactNode {
  return <span className="ui-row-age">{useAge(props.age, props.since)}</span>
}
