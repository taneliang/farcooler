/// Which of an address's places are on the runner just opened (ov-2035). The
/// address can be from before it: Add a New Runner is reached from a page on
/// another runner, whose workspace and terminal it still names, and a page
/// reopened a day later names a terminal that has been closed since.

import { findRunners, isUuid, type NamedRunner, type Places } from './readable-links'
import { destination, linkedRunner } from './work-screen'

/// The address to open `target` at: null when the page's own does, and the
/// runner alone when that one is another runner's.
export function ownAddress(target: NamedRunner, known: readonly NamedRunner[]): URL | null {
  const named = linkedRunner()
  if (!named || findRunners(known.some(r => r.id === target.id) ? known : [...known, target], named).some(r => r.id === target.id)) return null
  return destination(target.id, null)
}

/// `here` (in UUIDs) with what the runner doesn't have taken out, from the
/// `work_inventory` just read: a terminal that is gone makes it the Board, and
/// a workspace that is gone the one the runner opens on. A workspace by a name
/// that names nothing stays, for the page to say so (readable-links.ts).
export function placeOn(here: URL, inventory: string): { url: URL; terminalGone: boolean } {
  const { workspaces = [], worktrees = [], terminals = [] } = JSON.parse(inventory) as Places
  const url = new URL(here.href)
  const params = url.searchParams
  const missing = (name: string, list: readonly { id: string }[]) => {
    const word = params.get(name)
    return word !== null && !list.some(each => each.id === word)
  }
  const terminalGone = missing('terminal', terminals)
  if (missing('workspace', workspaces) && (terminalGone || isUuid(params.get('workspace')!))) {
    params.delete('workspace')
    if (missing('worktree', worktrees)) params.delete('worktree')
  }
  if (terminalGone) {
    for (const name of ['terminal', 'worktree']) params.delete(name)
    params.set('view', 'board')
    url.hash = ''
  }
  return { url, terminalGone }
}
