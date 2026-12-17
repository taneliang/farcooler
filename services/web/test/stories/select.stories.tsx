/// Select (ov-1741): the same box as an input, its list placed by Base UI.

import { Select, type SelectItem } from '../../src/client/ui'
import { LONG, many, WORD, type Meta, type Story } from './story'

export default { title: 'UI/Select' } satisfies Meta

const ITEMS: SelectItem[] = [{ id: 'default', label: 'Default for this runner' }, { id: 'opus', label: 'Opus' }, { id: 'old', label: 'Retired', disabled: true }]
const box = (props: Partial<Parameters<typeof Select>[0]>) => <div className="story-stack story-room"><Select id="pick" label="Model" items={ITEMS} value="default" {...props} /></div>

export const Rest: Story = { render: () => box({}) }
export const Empty: Story = { render: () => box({ items: [], value: null }) }
export const Open: Story = { window: true, click: '#pick', render: () => box({}) }
export const Invalid: Story = { render: () => box({ error: 'That model is not on this runner. Choose another.' }) }
export const Loading: Story = { render: () => box({ loading: true }) }
export const Disabled: Story = { render: () => box({ disabled: true }) }
export const Focus: Story = { focus: '#pick', render: () => box({}) }
export const LongText: Story = { window: true, click: '#pick', render: () => box({ label: LONG, items: [{ id: 'a', label: LONG }, { id: 'b', label: WORD }], value: 'a' }) }
export const ManyItems: Story = { window: true, click: '#pick', render: () => box({ items: many(40, i => ({ id: `m${i}`, label: `Model ${i + 1}` })), value: 'm20' }) }
export const Keyboard: Story = { keys: { opener: '#pick', role: 'listbox' }, render: () => box({}) }
