/// The old pages move the URL with `history.pushState` and `replaceState`,
/// which fire no event, so the frame (glacier-host.tsx) would not see a move
/// that leaves the shell store as it was (opening a terminal on the Terminals
/// page changes only `terminal=`). Every such write goes through here and is
/// told as `URL_MOVED`, so the frame looks at the URL again.

import { links } from './readable-links'

export const URL_MOVED = 'fc:url-moved'

/// `url` is in UUIDs; the address says it the readable way (readable-links.ts).
export function moveUrl(state: unknown, url: URL | string, push: boolean): void {
  links.move(state, url, push)
  window.dispatchEvent(new Event(URL_MOVED))
}
