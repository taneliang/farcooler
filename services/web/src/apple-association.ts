/// `/.well-known/apple-app-site-association` (ov-2053): which Apple apps may
/// use this host's passkeys. iOS shows an app the passkey sheet for this RP ID
/// only when this file names the app and the app is signed with
/// `webcredentials:<host>` (services/native, app.json).
///
/// **This list is the only gate.** iOS writes `https://<host>` as the client
/// data's origin, the same as this host's own page, so neither the runner nor
/// sshd can tell the two apart. (Android's `assetlinks.json` has the runner's
/// own certificate check behind it; this has nothing.) So the team is fixed
/// here, apart from the list: a listed bundle identifier is only ever the
/// owner's own, and another team's app can't be listed at all.
///
/// No `applinks` or `appclips`: the app opens no links of this host, so this
/// hands it this host's passkeys, and the saved passwords it has none of. With
/// none for this host the file isn't served, as `assetlinks.json` isn't.

import apps from './apple-apps.json'

/// The owner's Apple Team ID, public once served. Null until the owner gives
/// it, and then no file is served whatever the list says.
export const TEAM: string | null = 'H6A2TRW47J'

/// One of our bundle identifiers: the app's is `com.farcooler.ios.canary`
/// (ov-2067) and its test build's `dev.farcooler.spike.test`. No wildcard.
const APP = /^(com|dev)\.farcooler(\.[A-Za-z0-9-]+)+$/

/// The file for `host` out of `list`, or null when it names no app. One
/// malformed entry anywhere serves nothing, as assetlinks.ts.
export function appleAssociation(host: string, list: { hosts: Record<string, string[]> } = apps, team = TEAM): object | null {
  if (!team || !/^[A-Z0-9]{10}$/.test(team)) return null
  if (!Object.values(list.hosts ?? {}).flat().every(app => APP.test(app))) return null
  const mine = list.hosts?.[host] ?? []
  return mine.length ? { webcredentials: { apps: mine.map(app => `${team}.${app}`) } } : null
}
