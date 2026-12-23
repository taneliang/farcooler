/// Which runner the app reads, and the question a link has to pass first
/// (ov-2045, ov-2026's N-3). Any app or page can open `runner?at=<address>`,
/// and on a phone a loopback address is whichever app holds the port. So a
/// link only asks: `address` moves when the owner says Connect, and until then
/// nothing is sent there and the runner on show stays.
///
/// No React Native here: the Node tests run these as App.tsx does.

import { addressOf } from './source'
import { launchOf } from './wire'

export interface Choice {
  /// The launch address in use; null for the stand-in runner, undefined until the app knows how it was opened.
  readonly address: string | null | undefined
  /// The address a link asks for, waiting on the owner.
  readonly asked: string | null
}

export const START: Choice = { address: undefined, asked: null }

/// A link was opened. `unasked` is the walks' own, in a test build only
/// (test-setup/). A link that comes while a question is up is dropped: what
/// the owner is reading never changes under the button.
export function linked(choice: Choice, url: string | null, unasked = false): Choice {
  const at = addressOf(url)
  if (at === null) return choice
  if (unasked) return { address: at, asked: null }
  if (at === choice.address || choice.asked !== null) return choice
  return { ...choice, asked: at }
}

/// The link the app was launched with, or null. One that came since has its say first.
export function launched(choice: Choice, url: string | null, unasked = false): Choice {
  return choice.address === undefined ? linked({ ...choice, address: null }, url, unasked) : choice
}

/// Connect, to the address the question named.
export function confirmed(choice: Choice, asked: string): Choice {
  return choice.asked === asked ? { address: asked, asked: null } : choice
}

export function cancelled(choice: Choice): Choice {
  return { ...choice, asked: null }
}

/// The owner picked one of the account's runners instead (screens/Account.tsx).
export function left(choice: Choice): Choice {
  return { ...choice, address: null }
}

/// What the owner is told a launch address is: its origin, never the token. Null when it isn't a launch address.
export function originOf(address: string): string | null {
  return launchOf(address)?.origin ?? null
}
