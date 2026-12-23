/// Glacier's own dialogs: a terminal's Rename and Close (ticket-kit.tsx), a landing's repair (landings-kit.tsx) and the
/// keyboard map (Shell.tsx), each with what they call stood in for.

import { useState, type ReactNode } from 'react'

import { GlacierContext, type Glacier } from '@farcooler/glacier-core/select/hooks'
import { RepairQuestion } from '../../src/client/glacier/screens/landings-kit'
import { TerminalDialog } from '../../src/client/glacier/screens/ticket-kit'
import { KeyMap } from '../../src/client/glacier/shell/Shell'
import type { ShellWords } from '../../src/client/glacier/shell/words'
import type { TicketWords } from '@farcooler/glacier-core/select/ticket'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { Button, Dialog } from '../../src/client/ui'
import { landings, LANDINGS_WORDS, REPAIRS } from '../browser/landings-fixture'
import { LONG, NONE, WORD, type Meta, type Story } from './story'

export default { title: 'Glacier/Dialogs' } satisfies Meta

/// What a terminal's write answers: null (done), a reason, or never (still sending).
function Runner({ answer, children }: { answer: string | null | 'never'; children: ReactNode }) {
  const settle = () => (answer === 'never' ? new Promise<null>(NONE) : Promise.resolve(answer))
  const glacier = { actions: { terminal: settle, repair: () => Promise.resolve(true) } } as unknown as Glacier
  return <GlacierContext.Provider value={glacier}>{children}</GlacierContext.Provider>
}

const WORDS = {
  dialog: { cancel: 'Cancel', dismiss: 'Close' },
  rename: { title: 'Rename Terminal', field: 'Name', save: 'Rename' },
  close: { title: 'Close Terminal', save: 'Close Terminal', body: 'Its process ends. What it printed stays in the ticket’s activity.' },
} as TicketWords
const agent = (label: string): Entity<'agent'> => ({ id: 'a1', v: 1, terminal: 't1', label, glyph: 'run', rank: 0 })

function Terminal({ what, label = 'Native-hold reaps tmux', answer = null, submit = false }: { what: 'rename' | 'close'; label?: string; answer?: string | null | 'never'; submit?: boolean }) {
  const [open, setOpen] = useState(true)
  return <Runner answer={answer}>
    <Button id="opener" onClick={() => setOpen(true)}>Rename…</Button>
    {open && <TerminalDialog what={what} agent={agent(label)} words={WORDS} onClose={() => setOpen(false)} />}
    {submit && <SubmitOnce />}
  </Runner>
}
/// Presses the dialog's primary once it is there: its busy or refused state.
function SubmitOnce() {
  const [done, setDone] = useState(false)
  if (!done) queueMicrotask(() => {
    const primary = document.querySelector<HTMLButtonElement>('.ui-dialog [type="submit"]')
    if (primary) { primary.click(); setDone(true) }
  })
  return null
}

const landing = landings(Date.UTC(2026, 11, 8, 9, 40))[0]
function Repair({ which, title }: { which: number; title?: string }) {
  const repair = REPAIRS['l-ov-1736'][which]
  return <Runner answer={null}>
    <RepairQuestion workspace="w" landing={title ? { ...landing, title } : landing} repair={title ? { ...repair, confirm: title } : repair} words={LANDINGS_WORDS} onClose={NONE} />
  </Runner>
}

const KEYS = { keys: { palette: 'Search and run a command', composer: 'The orchestrator’s composer, and back', pane: 'Fold or dock the orchestrator', sidebar: 'Show or hide the sidebar', workspace: 'Switch workspace', back: 'Back', settings: 'Settings', help: 'This map', region: 'Next region (Shift: previous)', go: 'Go to Needs you, Board, Plan, Landings' } } as ShellWords
function Keys({ open = true, mac = false }: { open?: boolean; mac?: boolean }) {
  const [shown, setShown] = useState(open)
  return <>
    <Button id="opener" onClick={() => setShown(true)}>Keyboard map</Button>
    <Dialog title="Keyboard map" open={shown} onClose={() => setShown(false)} primary="Done" onSubmit={() => setShown(false)}><KeyMap words={KEYS} mac={mac} /></Dialog>
  </>
}

export const Rename: Story = { window: true, render: () => <Terminal what="rename" /> }
export const RenameEmpty: Story = { window: true, render: () => <Terminal what="rename" label="" /> }
export const RenameSending: Story = { window: true, render: () => <Terminal what="rename" answer="never" submit /> }
export const RenameRefused: Story = { window: true, render: () => <Terminal what="rename" answer="The runner didn’t take the name. Try again." submit /> }
export const RenameLongText: Story = { window: true, render: () => <Terminal what="rename" label={`${WORD} ${LONG}`} answer={LONG} submit /> }
export const Close: Story = { window: true, render: () => <Terminal what="close" /> }
export const CloseRefused: Story = { window: true, render: () => <Terminal what="close" answer="The terminal is still starting. Close it in a moment." submit /> }
export const RepairPlain: Story = { window: true, render: () => <Repair which={0} /> }
export const RepairWithReason: Story = { window: true, render: () => <Repair which={1} /> }
export const RepairLongText: Story = { window: true, render: () => <Repair which={1} title={`${LONG} ${WORD}`} /> }
export const KeyboardMap: Story = { window: true, render: () => <Keys /> }
export const KeyboardMapMac: Story = { window: true, render: () => <Keys mac /> }
export const Keyboard: Story = { keys: { opener: '#opener', role: 'dialog' }, render: () => <Keys open={false} /> }
