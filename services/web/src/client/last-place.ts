/// Where this browser was last (ov-1930): the runner, and the page and ticket
/// that were open on it, so reopening Far Cooler goes straight back instead of
/// to the runner chooser. Only an address is kept, in this site's storage and
/// never a secret: the way back in is the shared connection, or one passkey
/// prompt with no click (a session key, ov-1899, would make it no touch).

import { URL_MOVED } from './url-moves'

const KEY = 'fc-last-place'

export interface Place {
  account: string
  runner: string
  /// The address in UUIDs (readable-links.ts `here`): path, query and hash.
  href: string
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export function rememberPlace(store: Store, account: string, runner: string, here: URL): void {
  try {
    store.setItem(KEY, JSON.stringify({ account, runner, href: here.pathname + here.search + here.hash } satisfies Place))
  } catch {}
}

/// Sign Out: nothing is kept of where this browser was.
export function forgetPlace(store: Store): void {
  try {
    store.removeItem(KEY)
  } catch {}
}

/// A cold start: the bare address, with no query. A link to a workspace,
/// ticket or terminal that names no runner is not one (ov-1973): reopening the
/// last place there would throw away what the link names.
function bare(here: URL): boolean {
  return here.search === ''
}

/// The address to reopen at, when this account was the one last here and
/// `usable` says the runner can still be opened, and either `here` is bare (a
/// cold start) or it is a restored tab or relaunched PWA: its address names the
/// runner remembered, or the page was reloaded or came back to (`restored`).
/// Otherwise null: the page starts as it always did, and a link that names
/// another runner, or a place but no runner, is never overridden.
export function placeToReopen(store: Store, account: string, here: URL, usable: (runner: string) => boolean, restored = false): URL | null {
  if (here.pathname !== '/') return null
  let place: Place
  try {
    place = JSON.parse(store.getItem(KEY) ?? 'null') as Place
  } catch {
    return null
  }
  if (!place || place.account !== account || typeof place.runner !== 'string' || typeof place.href !== 'string') return null
  const named = here.searchParams.get('runner')
  if (named !== null) return (named === place.runner || restored) && usable(named) ? here : null
  if (!bare(here) || !usable(place.runner)) return null
  const back = new URL(place.href, here.origin)
  return back.origin === here.origin && back.searchParams.get('runner') === place.runner ? back : null
}

/// The runner remembered as last here when this is a reopen of it (as
/// `placeToReopen`, but a bare address or one naming it) and it can no longer
/// be opened: removed from the account, or refusing. Null when nothing is
/// remembered, or it can be opened, or the link names another runner. The page
/// says the runner is gone and offers the chooser, never another runner on its own.
export function goneRunner(store: Store, account: string, here: URL, usable: (runner: string) => boolean, restored = false): string | null {
  if (here.pathname !== '/') return null
  let place: Place
  try {
    place = JSON.parse(store.getItem(KEY) ?? 'null') as Place
  } catch {
    return null
  }
  if (!place || place.account !== account || typeof place.runner !== 'string' || typeof place.href !== 'string') return null
  const named = here.searchParams.get('runner')
  if (named !== null ? !(named === place.runner || restored) : !bare(here)) return null
  const runner = named ?? place.runner
  return usable(runner) ? null : runner
}

/// A reload, or a step back or forward to this page, is the page reopened (ov-1930).
export function restoredPage(): boolean {
  const type = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type
  return type === 'reload' || type === 'back_forward'
}

/// Keeps the runner in front with the address each time either changes; the
/// returned function names the runner once connected.
export function keepPlaceWith(store: Store, signingOut: () => boolean, here: () => URL, watch?: (told: () => void) => void): (account: string, runner: string) => void {
  let placed: { account: string; runner: string } | null = null
  const keep = () => placed && !signingOut() && rememberPlace(store, placed.account, placed.runner, here())
  window.addEventListener(URL_MOVED, keep)
  window.addEventListener('popstate', keep)
  watch?.(keep)
  return (account, runner) => {
    placed = { account, runner }
    keep()
  }
}
