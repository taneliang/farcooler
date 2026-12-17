/// Tooltip (ov-1741): where shortcuts live, after 500 ms of hover or at once on keyboard focus.

import { Button, IconButton, Tooltip } from '../../src/client/ui'
import { LONG, type Meta, type Story } from './story'

export default { title: 'UI/Tooltip' } satisfies Meta

export const Open: Story = { window: true, render: () => <div className="story-room"><Tooltip name="Hide orchestrator" keys="Ctrl+Shift+J" open><Button>Hide</Button></Tooltip></div> }
export const AtTheEdge: Story = { window: true, render: () => <div className="story-line story-room"><Tooltip name="Settings" keys="Ctrl+," open><IconButton icon="settings-2" label="Settings" /></Tooltip></div> }
export const LongText: Story = { window: true, render: () => <div className="story-room"><Tooltip name={LONG} keys="Ctrl+Alt+Shift+F12" open><Button>Hover me</Button></Tooltip></div> }
export const Focus: Story = { window: true, focus: '#tipped', render: () => <div className="story-room"><Tooltip name="Hide orchestrator" keys="Ctrl+Shift+J"><Button id="tipped">Hide</Button></Tooltip></div> }
