import { saveFailure } from './copy'
import { saveDevice } from './device'
import { relayCopy } from './relay-client'
import type { Session } from './session'
import { needsSaving, syncCopy, type Saved } from './vault'

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

/// Bring the relay's sealed copy up to date with this device, when this tab
/// has its key and the device changed since the last copy. A browser without
/// PRF has no copy: its storage is asked to persist instead, so the browser
/// is less likely to clear it.
///
/// After a touch, repair a missing, unreadable, or incomplete copy. Merge
/// the relay's authenticated runners before saving (ov-1009).
export function keepCopy(session: Session, recheck = false): Promise<void> {
  if (session.signingOut) return Promise.resolve()
  const work = (session.copyWork ?? Promise.resolve()).catch(() => {}).then(() => {
    if (!session.signingOut) return keepCopyNow(session, recheck)
  })
  session.copyWork = work
  return work
}

async function keepCopyNow(session: Session, recheck: boolean): Promise<void> {
  const { device } = session
  if (!session.vault) {
    if (device.runners?.length) void navigator.storage?.persist?.().catch(() => {})
    return
  }
  if (!recheck && !(await needsSaving(device))) return
  const saved = await syncCopy(relayCopy, session.vault.key, device, session.vault.uv)
  if (saved === 'saved') await saveDevice(device)
  copyNote(saved)
}

/// A copy the relay turned down is said once, in the banner under the header,
/// since this browser's runners then go when its storage does. A relay that
/// didn't answer isn't: the next touch tries again.
function copyNote(saved: Saved): void {
  if (saved === 'unreachable') return
  const note = $('copy-note')
  note.hidden = saved === 'saved'
  if (saved !== 'saved') $('copy-note-text').textContent = saveFailure(saved)
}
