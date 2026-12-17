/// What the browser itself said each time a passkey prompt failed (ov-1903).
///
/// The page's own words for a failed prompt are few: WebAuthn calls nearly
/// everything NotAllowedError. This keeps the DOMException's name and message,
/// how long the prompt lasted and how it was asked, for the Details under a
/// failure (`.passkey-details` in index.html), the console, and, as one word,
/// the runner's log (`endWord`).

import { shell } from './shell/store'

export interface Refusal {
  name: string
  message: string
  /// How long the browser took to refuse. Nearly nothing: no prompt was shown.
  ms: number
  /// What was asked: the verification, and PRF (vault.ts) when it was.
  asked: string
  /// Whether a tap still counted when it was asked, where the browser says.
  tapped: boolean | null
  visible: boolean
}

/// The last few since a passkey last answered, oldest first, are in the page's
/// store (`ShellState.passkeyRefusals`).
const KEPT = 4
const refusals = (): readonly Refusal[] => shell.read().passkeyRefusals

/// Call `listener` with the details whenever they change; empty for none.
export function onPasskeyDetails(listener: (details: string) => void): void {
  let last = passkeyDetails()
  shell.subscribe(() => {
    const now = passkeyDetails()
    if (now !== last) listener(last = now)
  })
}

function line(r: Refusal): string {
  const tap = r.tapped === null ? '' : r.tapped ? ', after a tap' : ', with no recent tap'
  return `${r.name}: ${r.message || '(no message)'} [${(r.ms / 1000).toFixed(1)} s, ${r.asked}${tap}${r.visible ? '' : ', page hidden'}]`
}

export const lastRefusal = (): Refusal | undefined => refusals().at(-1)

/// Every refusal kept, one to a line, or empty.
export const passkeyDetails = (): string => refusals().map(line).join('\n')

/// The words of a failure that a refused prompt can have caused.
const OURS = Object.freeze(['declined', 'failed', 'proof', 'passkey_declined', 'bad_key'])

/// `sentence`, with the last refusal after it when `word` can be its doing: for
/// a failure shown where there is no Details.
export function withPasskeyDetail(word: string, sentence: string): string {
  const last = lastRefusal()
  return last && OURS.includes(word) ? `${sentence} ${line(last)}` : sentence
}

/// The exceptions a runner knows by name (crates/rtc `reason::from_peer`).
const NAMES = Object.freeze(['NotAllowedError', 'AbortError', 'SecurityError', 'InvalidStateError', 'NotSupportedError', 'UnknownError', 'OperationError', 'TypeError'])

/// The word the runner is given for a sign-in the last refusal ended, or
/// undefined. Only a name: the runner's log takes none of a page's own text.
export function endWord(): string | undefined {
  const last = lastRefusal()
  return last && `passkey-${NAMES.includes(last.name) ? last.name : 'other'}` // platform copy: a word for the runner's log, never on the page
}

/// Run one passkey prompt, keeping what the browser said if it fails. An
/// answer clears what was kept.
export async function noting<T>(asked: string, prompt: () => Promise<T>): Promise<T> {
  const at = performance.now()
  const tapped = globalThis.navigator?.userActivation?.isActive ?? null
  const visible = globalThis.document?.visibilityState !== 'hidden'
  try {
    const answer = await prompt()
    shell.set({ passkeyRefusals: [] })
    return answer
  } catch (e) {
    const { name = 'Error', message = String(e) } = (e ?? {}) as Partial<Error>
    const refusal = { name, message, ms: Math.max(0, performance.now() - at), asked, tapped, visible }
    console.info(`passkey: ${line(refusal)}`) // platform copy: a browser console line, never on the page
    shell.set({ passkeyRefusals: [...refusals(), refusal].slice(-KEPT) })
    throw e
  }
}
