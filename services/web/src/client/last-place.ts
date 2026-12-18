/// Where this browser was last (ov-1930): the runner, and the page and ticket
/// that were open on it, so reopening Far Cooler goes straight back instead of
/// to the runner chooser. Only an address is kept, in this site's storage and
/// never a secret: the way back in is the shared connection, or one passkey
/// prompt with no click (a session key, ov-1899, would make it no touch).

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

/// The address to reopen at, when this account was the one last here and
/// `usable` says the runner can still be opened, and either `here` names no
/// runner (a cold start) or it is a restored tab or relaunched PWA: its address
/// names the runner remembered, or the page was reloaded or came back to
/// (`restored`). Otherwise null: the page starts as it always did, and a link
/// that names another runner is never overridden.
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
  if (!usable(place.runner)) return null
  const back = new URL(place.href, here.origin)
  return back.origin === here.origin && back.searchParams.get('runner') === place.runner ? back : null
}
