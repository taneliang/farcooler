/// The core's first answers, which the app waits for.

import { useEffect, useState } from 'react'

import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { TicketWords } from '@farcooler/glacier-core/select/ticket'
import type { Bridge } from '../core/bridge'
import type { RuleTable } from '../core/terminal-rules'
import { boardRead, landingsRead, needsList, otherBoard, otherNeeds, OTHERS, planRead } from '../fixture'
import { loadIcons } from '../icons/Icon'
import type { Projected } from '../runner'
import type { HomeWords } from '../screens/Home'
import type { ChatsWords } from '../screens/workspaces-drawn'
import type { PlanWords } from '../shared/Plan'
import type { BoardWords } from '../shared/Board'
import type { LandingsWords } from '../shared/Landings'
import { note } from './test-log'

/// What the core said, before anything draws: the frame's words (Needs
/// you's among them), the Board's, Landings', the Plan's, and the stand-in runner's lists as items.
export interface Loaded {
  words: { screens: Record<'home' | 'needs' | 'board' | 'plan' | 'landings', string>; tabBar: string; switchWorkspace: string; page: string; needs: NeedsWords; homePage: HomeWords; orchestrator: string; pane: string; thread: ThreadWords; chats: ChatsWords }
  boardWords: BoardWords
  landingsWords: LandingsWords
  planWords: PlanWords
  projected: Projected
  ticketWords: TicketWords
  /// The core's decisions for the embedded terminal.
  rules: RuleTable
}

async function load(core: Bridge): Promise<Loaded> {
  const now = Date.now()
  const [words, needs, board, landings, plan, boardWords, landingsWords, planWords, ticketWords, rules, ...boards] = await Promise.all([
    core.words(), core.needs(JSON.stringify({ items: [...needsList(now).items, ...otherNeeds(now)] })), core.board(JSON.stringify(boardRead(now))), core.landings(JSON.stringify(landingsRead(now))), core.call('glacierPlan', JSON.stringify(planRead(now))),
    core.boardWords(), core.landingsWords(), core.call('glacierPlanWords'), core.call('glacierTicketWords'), core.call('terminalRules'),
    ...OTHERS.map(other => core.board(JSON.stringify(otherBoard(now, other)))),
  ])
  const parsed = JSON.parse(words) as Loaded['words']
  return { words: parsed, boardWords: JSON.parse(boardWords) as BoardWords, landingsWords: JSON.parse(landingsWords) as LandingsWords, planWords: JSON.parse(planWords) as PlanWords, projected: { needs, board, landings, plan, boards: Object.fromEntries(OTHERS.map(({ id }, i) => [id, boards[i]])) }, ticketWords: JSON.parse(ticketWords) as TicketWords, rules: JSON.parse(rules) as RuleTable }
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
