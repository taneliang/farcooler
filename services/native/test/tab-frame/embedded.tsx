/// A ticket's embedded pages with no web view round them, which a browser has none of: their own components, as the
/// app's web export draws them (src/dom/locked-page.tsx). And the session they ask: the app's own half of it
/// (src/dom/page-sessions.ts) over a runner with one terminal, which a desktop has at 120 by 40.

import { createElement, type ComponentType } from 'react'
import { View, type ViewStyle } from 'react-native'

import GlacierChanges from '../../src/dom/GlacierChanges'
import GlacierTerminal from '../../src/dom/GlacierTerminal'
import { pageSession } from '../../src/dom/page-sessions'
import type { Heard, PageRunner } from '../../src/runner/pages'

const drawn = (Page: unknown) => ({ style, ...props }: { style?: ViewStyle }) => <View style={style}>{createElement(Page as ComponentType, props)}</View>
export const ChangesPage = drawn(GlacierChanges)
export const TerminalPage = drawn(GlacierTerminal)

/// What the app holds of the terminal now, and how many times it has attached to it.
export interface Terminal { streams: number; attached: number; writer: boolean; size: 'desktop' | 'phone' }

export function terminalRunner(): { pages: PageRunner; terminal: Terminal } {
  const terminal: Terminal = { streams: 0, attached: 0, writer: false, size: 'desktop' }
  let size = [120, 40]
  const listeners = new Set<(heard: Heard) => void>()
  const failed = (error: unknown): string => (error as Error).message
  const session = pageSession({
    terminals: async () => JSON.stringify([{ id: 'builder-1', columns: size[0], rows: size[1] }]),
    async attach() {
      terminal.streams++
      terminal.attached++
      return {
        write: async () => {}, free() {}, close() { terminal.streams-- },
        async resize(columns: number, rows: number) { size = [columns, rows]; terminal.size = columns === 120 && rows === 40 ? 'desktop' : 'phone' },
      }
    },
    terminal_writer_supported: () => true,
    async terminal_writer(_: string, action: string) {
      if (action !== 'status') terminal.writer = action !== 'release'
      return JSON.stringify({ writable: terminal.writer, label: '', reason: '', action: null })
    },
    on_terminal_writer_change() {},
  } as never, heard => { for (const each of [...listeners]) each(heard) }, { terminal: failed, review: failed, approved: raw => raw }, localStorage)
  return {
    terminal,
    pages: { link: 1, onLink: () => () => {}, ask: (call, body) => session.ask(call, body as never), listen: heard => { listeners.add(heard); return () => listeners.delete(heard) } },
  }
}
