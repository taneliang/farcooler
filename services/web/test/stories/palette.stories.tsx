/// Command palette (ov-1741): the core's commands, with their keys; what needs you ranks first.

import { useState } from 'react'

import { Button, CommandPalette, type PaletteCommand } from '../../src/client/ui'
import { LONG, many, NONE, type Meta, type Story } from './story'

export default { title: 'UI/Command palette' } satisfies Meta

const COMMANDS: PaletteCommand[] = [
  { id: 'answer', label: 'Answer the design agent on ov-1740', key: null, enabled: true, group: 'Needs you', status: 'ask' },
  { id: 'orchestrator', label: 'Ask the orchestrator…', key: 'Ctrl+J', enabled: true, group: 'Commands', icon: 'message-square' },
  { id: 'board', label: 'Go to Board', key: 'Alt+Shift+B', enabled: true, group: 'Commands', icon: 'kanban' },
  { id: 'close', label: 'Close Terminal', key: null, enabled: false, group: 'Commands', icon: 'square' },
]
function Opened({ commands = COMMANDS, loading = false, open = true }: { commands?: PaletteCommand[]; loading?: boolean; open?: boolean }) {
  const [shown, setShown] = useState(open)
  return <>
    <Button id="opener" onClick={() => setShown(true)}>Search and run</Button>
    <CommandPalette open={shown} loading={loading} commands={commands} onClose={() => setShown(false)} onRun={NONE} />
  </>
}

export const Open: Story = { window: true, render: () => <Opened /> }
export const Empty: Story = { window: true, render: () => <Opened commands={[]} /> }
export const Loading: Story = { window: true, render: () => <Opened commands={[]} loading /> }
export const LongText: Story = { window: true, render: () => <Opened commands={[{ id: 'a', label: LONG, key: 'Ctrl+Alt+Shift+F12', enabled: true, group: LONG, lead: 'ov-1919' }, ...COMMANDS]} /> }
export const ManyItems: Story = { window: true, render: () => <Opened commands={many(60, i => ({ id: `c${i}`, label: `Command ${i + 1}`, key: i % 3 ? null : `Alt+${i}`, enabled: i % 7 !== 3, group: `Group ${Math.floor(i / 10) + 1}`, icon: 'square' }))} /> }
export const Keyboard: Story = { keys: { opener: '#opener', role: 'dialog' }, render: () => <Opened open={false} /> }
