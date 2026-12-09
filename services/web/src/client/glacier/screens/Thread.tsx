/// An agent's thread, as the skeleton ov-1743 (the orchestrator pane) and a
/// ticket's Activity build on: bottom-anchored, rows measured, older rows
/// paged in as you scroll up, J / K through every row. Rows are drawn as
/// plain text here; the pane's own row kinds are ov-1743's.

import { memo, useCallback, type ReactNode } from 'react'

import { VirtualList } from '../components/list/VirtualList'
import { rowOf, threadRows } from '../select/board'
import { sameItems, useGlacier, useSelector, useTopic } from '../select/hooks'

export function Thread(props: { terminal: string; label: string }): ReactNode {
  const { terminal } = props
  const { actions, sync } = useGlacier()
  const topic = { kind: 'thread', terminal } as const
  useTopic(topic)
  const select = useCallback((state: Parameters<typeof threadRows>[0]) => threadRows(state, terminal), [terminal])
  const ids = useSelector(select, sameItems)
  const list = `thread:${terminal}`
  const activeKey = useSelector(state => state.ui.active[list] ?? null)
  const keyOf = useCallback((i: number) => ids[i], [ids])
  const row = useCallback((i: number, isActive: boolean) => <ThreadRow id={ids[i]} active={isActive} />, [ids])
  return (
    <section className="g-screen" aria-label={props.label}>
      <div className="g-body">
        <VirtualList
          label={props.label}
          idPrefix="g-thread"
          entry
          count={ids.length}
          keyOf={keyOf}
          row={row}
          estimate={44}
          anchor="bottom"
          activeKey={activeKey}
          onActive={key => actions.activate(list, key)}
          onNearStart={() => void sync.older(topic)}
        />
      </div>
    </section>
  )
}

const ThreadRow = memo(function ThreadRow(props: { id: string; active: boolean }): ReactNode {
  const select = useCallback(rowOf(props.id), [props.id])
  const row = useSelector(select)
  if (!row) return null
  return <div className="g-thread-row" data-kind={row.kind} data-active={props.active}>{row.text}</div>
})
