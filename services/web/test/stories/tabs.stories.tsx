/// Tabs (ov-1741): two to four views of one thing; the current one is a quiet fill.

import { useState } from 'react'

import { Tabs, type TabItem } from '../../src/client/ui'
import { LONG, type Meta, type Story } from './story'

export default { title: 'UI/Tabs' } satisfies Meta

function Live({ items }: { items: TabItem[] }) {
  const [value, setValue] = useState(items[0].id)
  return <Tabs label="Board" items={items} value={value} onChange={setValue} />
}
const BOARD: TabItem[] = [{ id: 'active', label: 'Active', count: 4 }, { id: 'backlog', label: 'Backlog', count: 12 }, { id: 'done', label: 'Done' }]

export const Rest: Story = { render: () => <Live items={BOARD} /> }
export const Loading: Story = { render: () => <Live items={[BOARD[0], { ...BOARD[1], loading: true }, BOARD[2]]} /> }
export const Disabled: Story = { render: () => <Live items={[BOARD[0], { ...BOARD[1], disabled: true }, BOARD[2]]} /> }
export const Focus: Story = { focus: '[role="tab"]', render: () => <Live items={BOARD} /> }
export const LongText: Story = { render: () => <Live items={[{ id: 'a', label: LONG, count: 99999 }, { id: 'b', label: 'Backlog' }, { id: 'c', label: LONG }, { id: 'd', label: 'Done' }]} /> }
