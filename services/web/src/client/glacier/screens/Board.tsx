/// The Board's list, as the skeleton ov-1742 builds on (ov-1751 §3, Board):
/// groups in the order you act on them, Backlog and Done as tabs, 36 px
/// rows, J / K through every row. It reads the store through selectors and
/// draws through VirtualList; it holds no timer and no connection.

import { memo, useCallback, type ReactNode } from 'react'

import { VirtualList } from '../components/list/VirtualList'
import { boardLines, groupTitle, ticketOf, type BoardLine, type BoardTab } from '../select/board'
import { sameItems, useGlacier, useSelector, useTopic } from '../select/hooks'

export const ROW_HEIGHT = 36

export interface BoardProps {
  workspace: string
  tab: BoardTab
  onTab(tab: BoardTab): void
  onOpen(ticket: string): void
  /// The age of a timestamp, as the row shows it.
  age(ms: number): string
}

export function Board(props: BoardProps): ReactNode {
  const { workspace, tab } = props
  const { actions } = useGlacier()
  useTopic({ kind: 'board', workspace })
  const select = useCallback((state: Parameters<typeof boardLines>[0]) => boardLines(state, tab), [tab])
  const lines = useSelector(select, sameItems)
  const list = `board:${tab}`
  const active = useSelector(state => state.ui.active[list] ?? -1)
  const opening = useSelector(state => state.topics[`board:${workspace}`]?.status !== 'live')
  const keyOf = useCallback((i: number) => lines[i], [lines])
  const row = useCallback(
    (i: number, isActive: boolean) => <BoardRow line={lines[i]} tab={tab} active={isActive} age={props.age} />,
    [lines, tab, props.age],
  )
  return (
    <section className="g-screen" aria-labelledby="g-board-title">
      <header className="g-head">
        <h1 id="g-board-title">Board</h1>
        <div className="g-tabs">
          {(['active', 'backlog', 'done'] as const).map(id => (
            <button key={id} type="button" className="quiet" aria-pressed={tab === id} onClick={() => props.onTab(id)}>
              {id === 'active' ? 'Board' : id === 'backlog' ? 'Backlog' : 'Done'}
            </button>
          ))}
        </div>
      </header>
      <div className="g-body" aria-busy={opening}>
        <VirtualList
          label="Tickets"
          idPrefix="g-board"
          count={lines.length}
          keyOf={keyOf}
          row={row}
          rowHeight={ROW_HEIGHT}
          active={active}
          onActive={index => actions.activate(list, index)}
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
const BoardRow = memo(function BoardRow(props: { line: BoardLine; tab: BoardTab; active: boolean; age(ms: number): string }): ReactNode {
  const { line } = props
  if (line.startsWith('head:')) {
    return <div className="g-line g-head-line" role="presentation">{groupTitle(props.tab, line.slice('head:'.length))}</div>
  }
  return <TicketLine id={line.slice('ticket:'.length)} active={props.active} age={props.age} />
})

const TicketLine = memo(function TicketLine(props: { id: string; active: boolean; age(ms: number): string }): ReactNode {
  const select = useCallback(ticketOf(props.id), [props.id])
  const ticket = useSelector(select)
  if (!ticket) return null
  return (
    <div className="g-line" data-active={props.active} data-ticket={ticket.key}>
      <span className="g-key">{ticket.key}</span>
      <span className="g-title">{ticket.title}</span>
      <span className="g-age">{props.age(ticket.since)}</span>
    </div>
  )
})
