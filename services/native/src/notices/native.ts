/// Notifications over the platform (ov-2075): Apple's token and its service
/// through expo-notifications and expo-application, the notifications showing,
/// and the one tapped. The rules are register.ts's and shown.ts's, which know
/// none of these.
///
/// An iPhone's alone: Android's pushes aren't built, and the app's tree on
/// react-native-web (scripts/nav-walk.mjs) has none.

import * as Application from 'expo-application'
import * as Notifications from 'expo-notifications'
import { AppState, Platform } from 'react-native'

import { FcDevice } from '../../modules/fc-device'
import { phoneNow, relay } from '../account/native'
import { isReminder, Reminders } from './reminders'
import { PushRegistration, type Standing } from './register'
import { goes, noticeOf, needsRead, type Goes, type Notice, type Tray } from './shown'

const HERE = Platform.OS === 'ios'

/// One that comes while the app is open shows too, as a browser's does. Reading what it names takes it down.
if (HERE) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true }),
  })
}

export const tray: Tray = {
  async shown() {
    if (!HERE) return []
    return (await Notifications.getPresentedNotificationsAsync()).flatMap(({ request }) => {
      const notice = noticeOf(request.content.data)
      return notice ? [{ id: request.identifier, notice }] : []
    })
  },
  dismiss: id => Notifications.dismissNotificationAsync(id),
  // Asks for no permission: the one for notifications covers it, and iOS does nothing where badges are off.
  async badge(count) {
    if (HERE) await Notifications.setBadgeCountAsync(count)
  },
}
/// For runner/remote.ts: each read of Needs you takes down what it shows is handled.
export const notices = needsRead(tray)

const registration = new PushRegistration({
  async permission(ask) {
    const now = await Notifications.getPermissionsAsync()
    const { granted, status } = !now.granted && now.canAskAgain && ask ? await Notifications.requestPermissionsAsync() : now
    return granted ? 'granted' : status === 'undetermined' ? 'undetermined' : 'denied'
  },
  token: async () => String((await Notifications.getDevicePushTokenAsync()).data),
  simulator: FcDevice.simulator === true,
  profile: () => Application.getIosPushNotificationServiceEnvironmentAsync(),
  unregister: () => Notifications.unregisterForNotificationsAsync(),
  call: relay.call,
  secret: () => relay.installSecret(),
  now: () => Date.now(),
}, phoneNow)

/// The phone's own notification a day before a key ends (ov-2115). iOS keeps it and shows it, with the app closed too.
const reminders = new Reminders({
  scheduled: async () => (await Notifications.getAllScheduledNotificationsAsync()).map(({ identifier }) => identifier),
  shown: async () => (await Notifications.getPresentedNotificationsAsync()).map(({ request }) => request.identifier),
  async schedule({ id, at, title, body }) {
    await Notifications.scheduleNotificationAsync({ identifier: id, content: { title, body, sound: 'default' }, trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: at } })
  },
  cancel: id => Notifications.cancelScheduledNotificationAsync(id),
  dismiss: id => Notifications.dismissNotificationAsync(id),
  now: () => Date.now(),
}, () => phoneNow()?.held ?? [])

/// For runner/remote.ts: the relay has been told of the keys as they are now.
export const told = (): Promise<void> => HERE ? registration.tell() : Promise.resolve()

/// How notifications stand on this phone, for the Account screen.
export const standing = (): Standing => HERE ? registration.standing : 'none'
export const onStanding = (listener: () => void): (() => void) => registration.onChange(listener)
/// The person's press: iOS asks them, if it hasn't.
export const turnOn = (): Promise<void> => registration.tell(true)
/// Signing out: the icon's number goes, and the token is for the relay to forget.
export const leaveNotices = (): string | null => {
  void tray.badge(0).catch(() => {})
  return HERE ? registration.leave() : null
}

/// Keep the relay told while the app runs. Returns the function that stops it.
export function keepTold(): () => void {
  if (!HERE) return () => {}
  let phone: ReturnType<typeof phoneNow> = null
  let stopKeys = (): void => {}
  const tell = (): void => {
    void registration.tell()
    void reminders.sync()
  }
  const follow = (): void => {
    const now = phoneNow()
    if (now !== phone) {
      stopKeys()
      phone = now
      stopKeys = now?.onChange(tell) ?? (() => {})
    }
    tell()
  }
  follow()
  const stopAccount = relay.onAccount(follow)
  // Allowed just now, on Account: iOS keeps none it wasn't allowed to show.
  const stopStanding = registration.onChange(() => void reminders.sync())
  const front = AppState.addEventListener('change', state => { if (state === 'active') tell() })
  // Not `tell`: it asks for the token, which calls this listener, without end.
  const token = Notifications.addPushTokenListener(({ data }) => void registration.heard(String(data)))
  return () => {
    stopKeys()
    stopAccount()
    stopStanding()
    front.remove()
    token.remove()
  }
}

/// A tap: where it goes, and on which runner (null: the one in use).
export interface Tap {
  runner: string | null
  goes: Goes
}

/// `heard` gets each notification tapped, the one that opened the app among them, once.
export function onTap(heard: (tap: Tap) => void): () => void {
  if (!HERE) return () => {}
  let last = ''
  const take = (response: Notifications.NotificationResponse | null): void => {
    if (response?.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return
    const { request, date } = response.notification
    // The one that opened the app is both kept and told.
    const id = `${request.identifier} ${date}`
    if (id === last) return
    last = id
    Notifications.clearLastNotificationResponse()
    const notice: Notice | null = noticeOf(request.content.data)
    const thread = (request.content as { threadIdentifier?: string | null }).threadIdentifier ?? null
    const to: Goes | null = isReminder(request.identifier) ? { link: { workspace: null, thing: { kind: 'list', place: 'home' } } } : goes(notice, thread)
    if (to) heard({ runner: notice?.runner ?? null, goes: to })
  }
  const sub = Notifications.addNotificationResponseReceivedListener(take)
  take(Notifications.getLastNotificationResponse())
  return () => sub.remove()
}

/// `heard` each time a notification comes while the app is open.
export function onArrival(heard: () => void): () => void {
  if (!HERE) return () => {}
  const sub = Notifications.addNotificationReceivedListener(heard)
  return () => sub.remove()
}
