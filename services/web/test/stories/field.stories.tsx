/// Input (ov-1741): the label above, a hint or an error below that names the fix.

import { Field } from '../../src/client/ui'
import { LONG, WORD, type Meta, type Story } from './story'

export default { title: 'UI/Input' } satisfies Meta

const box = (props: Parameters<typeof Field>[0]) => <div className="story-stack"><Field {...props} /></div>

export const Empty: Story = { render: () => box({ label: 'Name', placeholder: 'Name this workspace' }) }
export const Filled: Story = { render: () => box({ label: 'Branch', defaultValue: 'ov-1741-tokens', hint: 'One line.' }) }
export const Invalid: Story = { render: () => box({ label: 'Name', defaultValue: '', error: 'A workspace needs a name. Type one, or press Esc to cancel.' }) }
export const Loading: Story = { render: () => box({ label: 'Branch', defaultValue: 'ov-1741-tokens', loading: true }) }
export const Disabled: Story = { render: () => box({ label: 'Branch', defaultValue: 'ov-1741-tokens', disabled: true }) }
export const Focus: Story = { focus: 'input', render: () => box({ label: 'Branch', defaultValue: 'ov-1741-tokens' }) }
export const LongText: Story = { render: () => box({ label: LONG, defaultValue: WORD, error: LONG }) }
