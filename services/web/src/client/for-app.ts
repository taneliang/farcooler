/// Saving this browser's runners for the phone app (ov-2022), at /app.
///
/// The app takes its runners only from the statements the passkey signed
/// (pins.ts). A browser signs one when it enrolls, and only since ov-1597. So
/// a browser that enrolled before then, or whose extra touch was refused, opens
/// its runners from its own storage or the sealed copy while the app finds
/// nothing. This page says which it is, and one touch signs the statement: no
/// enrollment, and so no runner's terminal.
///
/// The statement says what one made at enrollment would: the runners and host
/// keys this browser already connects with. Only this page asks for it, so
/// nothing changes for someone who never opens /app.

import type { Device, Passkey, Signed } from './device'
import { listPins, type PinCall, pinKey, type PinsSaved, preparePins, savePins, vouchedRunners } from './pins'
import { b64url } from './vault'

export interface ForAppPage {
  status: (title: string, detail?: string, action?: { label: string; run: () => void }, cancel?: () => void, cancelLabel?: string) => void
  /// This browser's record as it stands: another passkey may answer the prompt and take over.
  device: () => Device
  call: PinCall
  rpId: string
  now: () => number
  /// One touch (device.ts `assertWith`). Throws `declined` or another word.
  sign: (passkey: Passkey, challenge: Uint8Array) => Promise<Signed>
  /// On to the runners, as this browser would have started.
  open: () => void
}

/// Whether the app would get every runner `device` can dial, with this host key or one pinned later. Null when the relay can't say.
export async function savedForApp(call: PinCall, device: Device, rpId: string): Promise<boolean | null> {
  const pins = await listPins(call)
  const passkey = device.passkey
  if (!pins || !passkey) return null
  const kept = await vouchedRunners(pins, { account: device.account, credential: b64url(passkey.id), spki: passkey.spki, rpId })
  return dialable(device).every(r => {
    const saved = kept?.runners.find(k => k.id === r.id)
    if (!saved) return false
    return saved.host_key === r.host_key || kept!.pinnedAt[pinKey(saved.id, saved.host_key)]! > (device.pinnedAt?.[pinKey(r.id, r.host_key)] ?? 0)
  })
}

const dialable = (device: Device) => (device.runners ?? []).filter(r => r.why === '')

export async function forAppScreen(page: ForAppPage, notice = ''): Promise<void> {
  const device = page.device()
  const names = dialable(device).map(r => r.label).join(', ')
  const open = { label: 'Continue in This Browser', run: page.open } // platform copy: goes on in this browser, not to the phone app (ov-2022)
  if (!device.passkey || !names) {
    return page.status('No runners to save yet', `This browser can’t open any of your runners, so there’s nothing to save for the app. Add a runner here first, then open ${page.rpId}/app again.`, open) // platform copy: what this browser's own passkey saves for the phone app (ov-2022)
  }
  page.status('Checking your runners…') // platform copy: what this browser's own passkey saves for the phone app (ov-2022)
  // Made before the click that signs it, so Safari sees nothing awaited between the two.
  const [saved, prepared] = await Promise.all([savedForApp(page.call, device, page.rpId), preparePins(device, page.rpId, page.now())])
  if (saved) return page.status('Your runners are ready for the app', `The app can open ${names} with this passkey. In the app, open Account, sign in, and use your passkey.`, open) // platform copy: what this browser's own passkey saves for the phone app (ov-2022)
  if (saved === null || !prepared) return page.status('Can’t check your runners', FAILED.unreachable, { label: 'Try Again', run: () => void forAppScreen(page) }, page.open, 'Not Now') // platform copy: what this browser's own passkey saves for the phone app (ov-2022)
  const run = async (): Promise<void> => {
    page.status('Saving your runners for the app…', 'Touch your passkey if your browser asks.') // platform copy: this browser's own passkey prompt (ov-2022)
    let answer: Signed
    try {
      answer = await page.sign(device.passkey!, prepared.challenge)
    } catch (e) {
      return forAppScreen(page, (e as Error).message === 'declined' ? FAILED.declined : FAILED.failed)
    }
    const kept = await savePins(page.call, device, page.rpId, prepared, answer)
    // Another touch would be refused the same way. Signing out of a browser frees no statement, but the
    // app takes any passkey whose runners are already saved.
    if (kept === 'full') return page.status('Your runners weren’t saved', 'Your account already keeps runners for as many passkeys as it can, so there’s no room for this browser’s. In the app, open Account, sign in, and use a passkey from another browser that opens your runners.', open) // platform copy: what this browser's own passkey saves for the phone app (ov-2022)
    // Read back, so what this says is what the app will find.
    await forAppScreen(page, kept === 'saved' ? FAILED.failed : FAILED[kept])
  }
  page.status('Save your runners for the app', notice || `The app doesn’t have ${names} yet. Select Use Passkey and touch your passkey once.`, { label: 'Use Passkey', run: () => void run() }, page.open, 'Not Now') // platform copy: this browser's own passkey prompt (ov-2022)
}

const FAILED: Record<Exclude<PinsSaved, 'saved' | 'full'> | 'declined' | 'failed', string> = Object.freeze({
  declined: 'Far Cooler didn’t get your passkey. Select Use Passkey and follow your browser’s prompt.', // platform copy: this browser's own passkey prompt (ov-2022)
  failed: 'Your runners weren’t saved for the app. Select Use Passkey to try again.', // platform copy: this browser's own passkey prompt (ov-2022)
  unreachable: 'Far Cooler couldn’t reach its service. Check your connection, then try again.', // platform copy: this browser page's own service (ov-2022)
  refused: 'Far Cooler couldn’t save your runners. Select Use Passkey to try again.', // platform copy: this browser's own passkey prompt (ov-2022)
})
