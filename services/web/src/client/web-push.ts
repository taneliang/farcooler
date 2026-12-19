// The browser owns permissions and the PushManager subscription.
import type { Notices } from './notices'
import { relayCopy } from './relay-client'
import { scriptUrl } from './script-url'

const worker = '/web-push-worker.js'
const configure = (action: string, body?: { endpoint: string }) => relayCopy(`account/web-push/${action}`, body)

async function subscription(): Promise<PushSubscription | null> {
  return await (await navigator.serviceWorker?.getRegistration('/'))?.pushManager?.getSubscription() ?? null
}

export async function stopWebPush(): Promise<void> {
  const kept = await subscription()
  if (!kept) return
  await kept.unsubscribe()
  await configure('remove', { endpoint: kept.endpoint })
}

/// The offer as the page's notice (ov-1751 §5): one toast, "Turn On Notifications" and "Not Now".
export const inviteNotice = (notices: Notices): Invite => ({
  show(words, on, away) {
    notices.say('notify', {
      title: words,
      sticky: true,
      action: on ? { label: 'Turn On Notifications', run: on } : undefined, // platform copy: this browser's notification permission (ov-1614)
      second: { label: on ? 'Not Now' : 'OK', run: away }, // platform copy: this browser's notification permission (ov-1614)
      dismissed: away,
    })
  },
  close: () => notices.clear('notify'),
})

/// The one step a Home Screen app offers on its first open (ov-1614): iOS
/// shows its Allow prompt only after a tap, and the Web Push button sits in
/// the account footer, where nobody looks.
export interface Invite {
  /// Show `words` with a button that turns notifications on (`on`), when it may, and one that puts the offer away.
  show(words: string, on: (() => void) | null, away: () => void): void
  close(): void
}

/// Whether the step was answered, kept in this app's own storage. Unreadable
/// storage offers it again rather than never.
const ANSWERED = 'fc-notify-answered'
function answered(): boolean {
  try { return localStorage.getItem(ANSWERED) !== null } catch { return false }
}
function remember(): void {
  try { localStorage.setItem(ANSWERED, '1') } catch {}
}

/// `navigator.standalone` is iOS's alone: true in a Home Screen web app.
const onHomeScreen = () => (navigator as Navigator & { standalone?: boolean }).standalone === true

const OFFER = 'Get a notification when an agent needs you.' // platform copy: this browser's notification permission (ov-1614)
const DENIED = 'Notifications are off for Far Cooler. To get them, allow notifications for Far Cooler in Settings.' // platform copy: iOS's own notification permission (ov-1614)
const FAILED = 'Far Cooler couldn’t turn on notifications. Try again.' // platform copy: this browser's push subscription (ov-1614)

export function mountWebPush(button: HTMLButtonElement, note: HTMLElement, invite?: Invite): void {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return
  void prepare().catch(() => {})

  async function prepare() {
    const existing = await subscription()
    const { status, body } = await configure('key', existing ? { endpoint: existing.endpoint } : undefined)
    if (status !== 200) return
    let kept = body?.enrolled === true ? existing : null
    let stale = kept ? null : existing
    const key = typeof body?.key === 'string' ? body.key : null
    if (!key && !kept) return
    const registration = key ? await navigator.serviceWorker.register(scriptUrl(worker)) : null
    if (registration) await navigator.serviceWorker.ready
    const draw = () => button.setAttribute('aria-pressed', String(Boolean(kept)))
    draw()
    button.hidden = false
    /// Ask to be allowed, then subscribe. The ask comes before anything is
    /// awaited: iOS shows its prompt only from the tap itself.
    async function turnOn(): Promise<NotificationPermission> {
      if (!key || !registration) throw new Error()
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') return permission
      // subscribe() can return the old endpoint, which may still belong
      // to the previous account. Replace it before registering again.
      if (stale) {
        await stale.unsubscribe()
        stale = null
      }
      const fresh = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      try {
        const added = await configure('add', { endpoint: fresh.endpoint })
        if (added.status !== 200) throw new Error()
        kept = fresh
      } catch (error) {
        await fresh.unsubscribe()
        throw error
      }
      invite?.close()
      return permission
    }
    button.onclick = async () => {
      button.disabled = true
      note.hidden = true
      try {
        if (kept) {
          await stopWebPush()
          kept = null
        } else if (key && registration) {
          if (await turnOn() !== 'granted') throw new Error()
        }
      } catch {
        note.hidden = false
      } finally {
        draw()
        button.hidden = !key && !kept
        button.disabled = false
      }
    }
    if (invite && key && !kept && onHomeScreen() && Notification.permission === 'default' && !answered()) offer(invite, turnOn, draw)
  }
}

function offer(invite: Invite, turnOn: () => Promise<NotificationPermission>, draw: () => void): void {
  const away = (): void => {
    remember()
    invite.close()
  }
  let asking = false
  const accept = async (): Promise<void> => {
    if (asking) return
    asking = true
    try {
      const permission = await turnOn()
      if (permission === 'granted') remember()
      // iOS asks once: after a no, only Settings can change it.
      if (permission === 'denied') {
        remember()
        invite.show(DENIED, null, away)
      }
    } catch {
      invite.show(FAILED, () => void accept(), away)
    } finally {
      draw()
      asking = false
    }
  }
  invite.show(OFFER, () => void accept(), away)
}
