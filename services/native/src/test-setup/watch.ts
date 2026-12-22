/// What a real runner's screens hold, each time it moves, for the local test
/// setup's log (the device walks wait on it). In a test build only (index.ts):
/// these lines carry Needs you's titles and the thread's text.

import { needLines } from '@farcooler/glacier-core/select/needs'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import type { nativeGlacier } from '../glacier'
import { note } from './note'

type Glacier = ReturnType<typeof nativeGlacier>

export function watchNeeds(glacier: Glacier): () => void {
  let said = ''
  return glacier.store.subscribe(() => {
    const state = glacier.store.read()
    const titles = [...state.server.need.byId.values()].map(need => need.title)
    const now = JSON.stringify(titles)
    if (now === said || state.topics.needs?.status !== 'live') return
    said = now
    void note('runner: needs', { lines: needLines(state).length, titles })
  })
}

/// The same for the orchestrator's thread: how many of its rows are read, each time that moves.
export function watchThread(glacier: Glacier, workspace: string): () => void {
  let said = ''
  return glacier.store.subscribe(() => {
    const state = glacier.store.read()
    const terminal = orchestratorTerminal(state, workspace)
    if (!terminal || state.topics[`thread:${terminal}`]?.status !== 'live') return
    const rows = [...state.server.row.byId.values()].filter(row => row.thread === terminal)
    const now = `${terminal}:${rows.length}`
    if (now === said) return
    said = now
    void note('runner: thread', { terminal, rows: rows.length, last: rows.sort((a, b) => a.ord - b.ord).at(-1)?.text.slice(0, 80) ?? null })
  })
}
