/// Adding this browser's passkey to the account (ov-1616): the page says what
/// it is about to do, and the passkey sheet opens only from its own button.
///
/// It used to ask as soon as it was needed, and the sheet covered the page
/// before anyone could read it.

import { registerFailure } from './copy'
import type { Registered } from './sealed'

export interface RegisterPage {
  status: (title: string, detail?: string, action?: { label: string; run: () => void }) => void
  /// One try (sealed.ts `registerDevice`), which asks for one touch.
  attempt: () => Promise<Registered>
  registered: () => Promise<void>
}

const TITLE = 'Add this browser to your account' // platform copy: this browser's own registration (ov-1616)
const WORDS = 'Select Register This Browser, then touch your passkey. This adds the browser to your account’s list of devices. Each runner still decides for itself whether to let it in.' // platform copy: this browser's own passkey (ov-1616)

export function registerScreen(page: RegisterPage, words = WORDS): void {
  page.status(TITLE, words, { label: 'Register This Browser', run: () => void run(page) }) // platform copy: this browser's own registration (ov-1616)
}

async function run(page: RegisterPage): Promise<void> {
  page.status('Adding this browser to your account…', 'Touch your passkey if your browser asks.') // platform copy: this browser's own passkey (ov-1616)
  // Nothing awaited before this: Safari prompts only from the click.
  const done = await page.attempt()
  if (!done.ok) return registerScreen(page, registerFailure(done.word))
  await page.registered()
}
