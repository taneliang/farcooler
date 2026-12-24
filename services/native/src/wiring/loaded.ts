/// The core's first answers, which the app waits for.

import { useEffect, useState } from 'react'

import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { TicketWords } from '@farcooler/glacier-core/select/ticket'
import type { Bridge } from '../core/bridge'
import type { RuleTable } from '../core/terminal-rules'
import { boardRead, landingsRead, needsList } from '../fixture'
import { loadIcons } from '../icons/Icon'
import type { Projected } from '../runner'
import type { BoardWords } from '../shared/Board'
import type { LandingsWords } from '../shared/Landings'
import { note } from './test-log'

/// What the core said, before anything draws: the frame's words (Needs
/// you's among them), the Board's, Landings', and the stand-in runner's lists as items.
export interface Loaded {
  words: { screens: Record<'home' | 'needs' | 'board' | 'landings', string>; more: string; tabBar: string; switchWorkspace: string; page: string; needs: NeedsWords; orchestrator: string; pane: string; thread: ThreadWords }
  boardWords: BoardWords
  landingsWords: LandingsWords
  projected: Projected
  ticketWords: TicketWords
  /// The core's decisions for the embedded terminal.
  rules: RuleTable
}

async function load(core: Bridge): Promise<Loaded> {
  const now = Date.now()
  const [words, needs, board, landings, boardWords, landingsWords, ticketWords, rules] = await Promise.all([
    core.words(), core.needs(JSON.stringify(needsList(now))), core.board(JSON.stringify(boardRead(now))), core.landings(JSON.stringify(landingsRead(now))),
    core.boardWords(), core.landingsWords(), core.call('glacierTicketWords'), core.call('terminalRules'),
  ])
  const parsed = JSON.parse(words) as Loaded['words']
  return { words: parsed, boardWords: JSON.parse(boardWords) as BoardWords, landingsWords: JSON.parse(landingsWords) as LandingsWords, projected: { needs, board, landings }, ticketWords: JSON.parse(ticketWords) as TicketWords, rules: JSON.parse(rules) as RuleTable }
}

/// Null until the core has answered. Throws what it failed with.
export function useLoaded(core: Bridge): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [broken, setBroken] = useState<{ error: unknown } | null>(null)
  useEffect(() => {
    const start = performance.now()
    // Without them the words still work.
    const icons = loadIcons().catch(() => {})
    load(core).then(l => {
      void icons.then(() => setLoaded(l))
      // The first calls' cost, the wasm's load among it, for the report.
      note?.('core: start', { ok: true, loadMs: core.loadMs, firstMs: performance.now() - start, calls: core.costs })
    }, e => {
      setBroken({ error: e })
      note?.('core: start', { ok: false, text: String(e) })
    })
  }, [core])
  // The app's own Held says so, and Try Again there starts the core over.
  if (broken) throw broken.error
  return loaded
}
