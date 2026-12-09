/// The Board's list, as the skeleton ov-1742 builds on (ov-1751 §3, Board):
/// groups in the order you act on them, Backlog and Done as tabs, 36 px
/// rows, J / K through every row. It reads the store through selectors and
/// draws through VirtualList; it holds no timer and no connection.

import { memo, useCallback, type ReactNode } from 'react'

import { VirtualList } from '../components/list/VirtualList'
import { boardLines, boardTabs, groupOf, sameTabs, ticketOf, type BoardLine } from '../select/board'
import { sameItems, useGlacier, useSelector, useTopic } from '../select/hooks'

export const ROW_HEIGHT = 36

export interface BoardProps {
  workspace: string
  /// The screen's name and its list's, in the core's words.
  title: string
  label: string
  /// The tab showing, by the core's id; null for the first.
  tab: string | null
  onTab(tab: string): void
  onOpen(ticket: string): void
  /// The age of a timestamp, as the row shows it.
  age(ms: number): string
}

export function Board(props: BoardProps): ReactNode {
  const { workspace } = props
  const { actions } = useGlacier()
  useTopic({ kind: 'board', workspace })
  const tabs = useSelector(boardTabs, sameTabs)
  const tab = props.tab ?? tabs[0]?.id ?? ''
  const select = useCallback((state: Parameters<typeof boardLines>[0]) => boardLines(state, tab), [tab])
  const lines = useSelector(select, sameItems)
  const list = `board:${tab}`
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  const opening = useSelector(state => state.topics[`board:${workspace}`]?.status !== 'live')
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const row = useCallback(
    (i: number, isActive: boolean) => <BoardRow line={lines[i]} active={isActive} age={props.age} />,
    [lines, props.age],
  )
  return (
    <section className="g-screen" aria-labelledby="g-board-title">
      <header className="g-head">
        <h1 id="g-board-title">{props.title}</h1>
        <div className="g-tabs">
          {tabs.map(each => (
            <button key={each.id} type="button" className="quiet" aria-pressed={tab === each.id} onClick={() => props.onTab(each.id)}>
              {each.title}
            </button>
          ))}
        </div>
      </header>
      <div className="g-body" aria-busy={opening}>
        <VirtualList
          label={props.label}
          idPrefix="g-board"
          entry
          count={lines.length}
          keyOf={keyOf}
          row={row}
          rowHeight={ROW_HEIGHT}
          activeKey={activeKey}
          onActive={key => actions.activate(list, key)}
          onOpen={index => {
            const line = lines[index]
            if (line.startsWith('ticket:')) props.onOpen(line.slice('ticket:'.length))
          }}
        />
      </div>
    </section>
  )
}

/// One line: a group's head, or a ticket that renders when it changes and
/// at no other time.
const BoardRow = memo(function BoardRow(props: { line: BoardLine; active: boolean; age(ms: number): string }): ReactNode {
  const { line } = props
  if (line.startsWith('head:')) return <GroupHead id={line.slice('head:'.length)} />
  return <TicketLine id={line.slice('ticket:'.length)} active={props.active} age={props.age} />
})

const GroupHead = memo(function GroupHead(props: { id: string }): ReactNode {
  const select = useCallback(groupOf(props.id), [props.id])
  const group = useSelector(select)
  return <div className="g-line g-head-line" role="presentation">{group?.title}</div>
})

const TicketLine = memo(function TicketLine(props: { id: string; active: boolean; age(ms: number): string }): ReactNode {
  const select = useCallback(ticketOf(props.id), [props.id])
  const ticket = useSelector(select)
  if (!ticket) return null
  return (
    <div className="g-line" data-active={props.active} data-ticket={ticket.key} data-pending={ticket.pending}>
      <span className="g-key">{ticket.key}</span>
      <span className="g-title">{ticket.title}</span>
      <span className="g-age">{props.age(ticket.since)}</span>
    </div>
  )
})
