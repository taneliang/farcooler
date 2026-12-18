/// The frame's command palette with the workspace's tickets in it (ov-1897).
/// A component of its own, so that the tickets arriving or changing draw this
/// and not the frame. While it shows every command, it reads the board's
/// tickets (`search:<workspace>`), and lists those the words typed find:
///
/// - a key typed, exactly or its start, puts its tickets first, so Enter opens;
/// - otherwise the commands that say the words, then tickets by title, then
///   the commands that only hold the letters in order.

import { useCallback, useMemo, type ReactNode } from 'react'

import { CommandPalette, type PaletteCommand } from '../../ui/palette'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import { useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { findTickets, searchable } from '@farcooler/glacier-core/select/search'

export interface PaletteProps {
  open: boolean
  /// Whether it is the whole palette, which finds tickets (⌘O's workspaces don't).
  tickets: boolean
  workspace: string
  /// The tickets' heading, in the core's words.
  heading: string
  commands: PaletteCommand[]
  onRun(id: string): void
  onClose(): void
  focusAfter(): HTMLElement | null
}

const NONE: ReadonlyMap<string, Entity<'ticket'>> = Object.freeze(new Map<string, Entity<'ticket'>>())

export function Palette(props: PaletteProps): ReactNode {
  const { open, workspace, heading } = props
  const reads = open && props.tickets
  useTopic(reads ? { kind: 'search', workspace } : null)
  const found = useSelector(state => (reads ? state.server.found.byId : NONE))
  const loading = useSelector(state => reads && state.topics[`search:${workspace}`]?.status !== 'live')
  const index = useMemo(
    () => searchable([...found.values()].filter(ticket => !ticket.workspace || ticket.workspace === workspace)),
    [found, workspace],
  )
  const arrange = useCallback((query: string, matched: PaletteCommand[]): PaletteCommand[] => {
    const { byKey, byTitle } = findTickets(index, query)
    if (!byKey.length && !byTitle.length) return matched
    const row = (ticket: Entity<'ticket'>): PaletteCommand =>
      ({ id: `t:${ticket.id}`, label: ticket.title, lead: ticket.key, key: null, enabled: true, group: heading, status: ticket.glyph })
    if (byKey.length) return [...byKey, ...byTitle].map(row).concat(matched)
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const says = matched.filter(command => words.every(word => command.label.toLowerCase().includes(word)))
    return [...says, ...byTitle.map(row), ...matched.filter(command => !says.includes(command))]
  }, [index, heading])
  return (
    <CommandPalette open={open} onClose={props.onClose} commands={props.commands} onRun={props.onRun}
      focusAfter={props.focusAfter} arrange={arrange} loading={loading} />
  )
}
