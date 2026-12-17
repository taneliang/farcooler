/// Menu (ov-1741): opens on click or Enter, never on hover; destructive entries last, after a separator.

import { Button, Menu, type MenuEntry } from '../../src/client/ui'
import { LONG, many, NONE, type Meta, type Story } from './story'

export default { title: 'UI/Menu' } satisfies Meta

const ENTRIES: MenuEntry[] = [
  { id: 'open', label: 'Open conversation', icon: 'message-square', keys: '↵' },
  { id: 'terminal', label: 'Show terminal', icon: 'square-terminal', keys: 'T' },
  { id: 'rename', label: 'Rename…', icon: 'pencil', disabled: true },
  { id: 'sync', label: 'Refreshing', loading: true },
  { separator: true, id: 'sep' },
  { id: 'stop', label: 'Stop agent', icon: 'square', danger: true },
]
const menu = (entries: MenuEntry[]) => <div className="story-room"><Menu trigger={<Button id="actions" icon="ellipsis">Agent actions</Button>} entries={entries} onSelect={NONE} /></div>

export const Closed: Story = { render: () => menu(ENTRIES) }
export const Open: Story = { window: true, click: '#actions', render: () => menu(ENTRIES) }
export const Loading: Story = { window: true, click: '#actions', render: () => menu([{ id: 'looking', label: 'Looking for repairs…', loading: true }]) }
export const Empty: Story = { window: true, click: '#actions', render: () => menu([{ id: 'nothing', label: 'Nothing to repair', disabled: true }]) }
export const LongText: Story = { window: true, click: '#actions', render: () => menu([{ id: 'a', label: LONG, icon: 'pencil', keys: 'Ctrl+Shift+R' }, { id: 'b', label: 'Stop agent', danger: true }]) }
export const ManyItems: Story = { window: true, click: '#actions', render: () => menu(many(30, i => ({ id: `e${i}`, label: `Entry ${i + 1}` }))) }
export const Keyboard: Story = { keys: { opener: '#actions', role: 'menu' }, render: () => menu(ENTRIES) }
