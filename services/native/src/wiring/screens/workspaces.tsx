import { useMemo, useState, type ReactNode } from 'react'

import { useSelector } from '@farcooler/glacier-core/select/hooks'
import { Workspaces } from '../../screens/Workspaces'
import { ConnectionLine, MarkAt, SaidBeside, useSpins } from '../../screens/Connection'
import type { Part } from '../front'
import type { Wired } from '../stack'
import { frontOf } from '../ways'

/// Workspaces (ov-2246): every chat, and beside the one on show where there is room for both.
export function WorkspacesPage({ app, part }: { app: Wired; part: Part }): ReactNode {
  const { spaces: { rows, pin, read }, place: { screen, nav, space }, loaded: { words }, clock, connection: { source } } = app
  const spins = useSpins(), told = useSelector(state => state.topics.chats?.status === 'live')
  // The one on show beside the list is being read: its mark is the runner's to take away, a moment later.
  const both = screen === 'both', on = both ? nav.at : null
  const shown = useMemo(() => rows.map(row => row.id === on && row.unread ? { ...row, unread: false } : row), [rows, on])
  const [reading, setReading] = useState(false)
  // A lost connection is said once (ov-2345): by the chat beside, where there is one, else here.
  const line = <SaidBeside.Provider value={both}><MarkAt.Provider value={setReading}><ConnectionLine topic="chats" /></MarkAt.Provider></SaidBeside.Provider>
  return <Workspaces rows={shown} chosen={on} beside={frontOf(screen, nav.columns) === 'both'} line={line} reading={reading} opening={!told && !!source && spins} words={words.chats} clock={clock} insets={part.insets} onOpen={space} onPin={pin} onRead={read} />
}
