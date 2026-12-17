/// Button and icon button (ov-1741): each variant at rest, busy, disabled, focused, and with words too long for it.

import { Button, IconButton } from '../../src/client/ui'
import { LONG, type Meta, type Story } from './story'

export default { title: 'UI/Button' } satisfies Meta

const VARIANTS = ['primary', 'secondary', 'ghost'] as const
const all = (props: { loading?: boolean; disabled?: boolean }) => <div className="story-line">
  {VARIANTS.map(variant => <Button key={variant} variant={variant} icon="plus" {...props}>New ticket</Button>)}
  <IconButton icon="settings-2" label="Settings" {...props} />
</div>

export const Variants: Story = { render: () => all({}) }
export const Loading: Story = { render: () => all({ loading: true }) }
export const Disabled: Story = { render: () => all({ disabled: true }) }
export const Focus: Story = { focus: '#focused', render: () => <div className="story-line"><Button id="focused" variant="primary">Start work</Button></div> }
export const IconFocus: Story = { focus: '#focused', render: () => <div className="story-line"><IconButton id="focused" icon="x" label="Close" /></div> }
export const LongText: Story = { render: () => <div className="story-stack">{VARIANTS.map(variant => <Button key={variant} variant={variant} icon="plus">{LONG}</Button>)}</div> }
