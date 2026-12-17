/// Dialog (ov-1741): one primary at the bottom right; Ctrl or Command with Enter submits; Escape and the scrim close.

import { useState, type ReactNode } from 'react'

import { Button, Dialog, Field, Select } from '../../src/client/ui'
import { LONG, many, NONE, WORD, type Meta, type Story } from './story'

export default { title: 'UI/Dialog' } satisfies Meta

function Opened({ children, open = true, ...props }: Partial<Parameters<typeof Dialog>[0]> & { children?: ReactNode }) {
  const [shown, setShown] = useState(open)
  return <>
    <Button id="opener" onClick={() => setShown(true)}>Start work…</Button>
    <Dialog title="Start work" primary="Start work" onSubmit={NONE} {...props} open={shown} onClose={() => setShown(false)}>{children ?? <>
      <Field label="Ticket" defaultValue="ov-1744" />
      <Select label="Model" items={[{ id: 'default', label: 'Default for this runner' }, { id: 'opus', label: 'Opus' }]} value="default" />
    </>}</Dialog>
  </>
}

export const Open: Story = { window: true, render: () => <Opened /> }
export const Busy: Story = { window: true, render: () => <Opened busy /> }
export const Disabled: Story = { window: true, render: () => <Opened disabled><Field label="Name" defaultValue="" error="A terminal needs a name." /></Opened> }
export const Destructive: Story = { window: true, render: () => <Opened title="Close terminal" primary="Close terminal" dismiss="Keep it" destructive><p>Its process ends, and what it printed is kept.</p></Opened> }
export const LongText: Story = { window: true, render: () => <Opened title={LONG} primary={WORD} dismiss={WORD}><p>{LONG} {WORD}</p><Field label={LONG} defaultValue={WORD} /></Opened> }
export const ManyItems: Story = { window: true, render: () => <Opened>{many(30, i => <Field key={i} label={`Field ${i + 1}`} defaultValue={`value ${i + 1}`} />)}</Opened> }
export const Keyboard: Story = { keys: { opener: '#opener', role: 'dialog' }, render: () => <Opened open={false} /> }
