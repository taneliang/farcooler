/// How a sign-in asks the passkey, and what it leaves out after a refusal
/// (ov-1903).
///
/// A sign-in needs only a signature. The prompt also asks for the passkey's
/// PRF output (vault.ts), which keeps the sealed copy current, and discourages
/// verification, which saves a PIN. Most sites ask for neither, and a passkey
/// manager that trips on one refuses the whole prompt: in iPhone Safari with
/// 1Password the tap does nothing, and the page hears NotAllowedError.
///
/// So each refusal makes the next prompt plainer, one difference at a time,
/// and Details says which one was answered. What was answered is kept for
/// `KEEP_MS`, so later sign-ins start there; then the full prompt is tried
/// again, since without PRF this browser can't update its sealed copy.

import { lastRefusal, noting } from './passkey-errors'
import { shell } from './shell/store'

export interface Ask {
  prf: boolean
  userVerification: 'discouraged' | 'preferred'
}

export const ASKS: readonly Ask[] = Object.freeze<Ask[]>([
  { prf: true, userVerification: 'discouraged' },
  { prf: false, userVerification: 'discouraged' },
  { prf: false, userVerification: 'preferred' },
])

const KEY = 'fc-passkey-ask'
const KEEP_MS = 7 * 24 * 60 * 60 * 1000

function kept(): number {
  try {
    const { step, until } = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return ASKS[step] && Date.now() < until ? step : 0
  } catch {
    return 0
  }
}

function keep(step: number): void {
  try {
    if (!step) localStorage.removeItem(KEY)
    else if (kept() !== step) localStorage.setItem(KEY, JSON.stringify({ step, until: Date.now() + KEEP_MS }))
  } catch {
    // A browser that keeps nothing starts from the full prompt each time.
  }
}

/// Prompt with what hasn't been refused yet. `prompt` runs at once, inside the
/// click there may be.
export async function asking<T>(prompt: (ask: Ask) => Promise<T>): Promise<T> {
  const step = shell.read().passkeyStep ?? kept()
  const ask = ASKS[step]!
  try {
    const answer = await noting(`uv ${ask.userVerification}${ask.prf ? ', PRF' : ''}`, () => prompt(ask)) // platform copy: how this browser's passkey prompt was asked, for Details (ov-1903)
    shell.set({ passkeyStep: step })
    keep(step)
    return answer
  } catch (e) {
    // Refused at once with no tap behind it is the browser wanting a tap
    // (a reconnect by itself), and says nothing about what was asked.
    const refusal = lastRefusal()
    if (refusal && (refusal.tapped || refusal.ms >= 1000)) shell.set({ passkeyStep: (step + 1) % ASKS.length })
    throw e
  }
}
