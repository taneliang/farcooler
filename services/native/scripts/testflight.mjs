#!/usr/bin/env node
// What testflight.yml asks App Store Connect (ov-2067). Node's own modules
// only: the jobs that run this hold Apple's keys and install nothing.
//
//   testflight.mjs check               may an upload work? Read-only
//   testflight.mjs guard BUILD         exit 1 unless BUILD is above every uploaded build
//   testflight.mjs write-key DIR       the API key as AuthKey_<id>.p8, for Apple's tools
//   testflight.mjs entitlements [extension]  what the app, or its notification extension, may claim, as a plist
//   testflight.mjs export-options      ExportOptions.plist
//   testflight.mjs signed FILE [extension]   exit 1 unless the entitlements it is signed with (as JSON) are right
//
// Secrets come from the environment, under the names GitHub holds them by. The
// repository is public and so are its logs: nothing here prints a secret, an
// answer of Apple's as it came, or a name (a certificate's or a tester group's).

import { execFileSync } from 'node:child_process'
import { createPrivateKey, sign, X509Certificate } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const app = JSON.parse(readFileSync(resolve(import.meta.dirname, '../app.json'), 'utf8')).expo
export const BUNDLE_ID = app.ios.bundleIdentifier
/// The notification extension (ov-2075). notify-extension.js makes the same names, and
/// testflight.test.mjs holds the two together: this file installs nothing, and that one needs Expo.
export const EXTENSION_ID = `${BUNDLE_ID}.notify`
const NOTICES = `${BUNDLE_ID}.notices`
/// The hosts a passkey is made for (proto/android-apps.json lists the same two).
const HOSTS = ['app.canary.farcooler.com', 'app.farcooler.com']

/// A secret holding a file: the text itself, or its base64.
const file = text => /^\s*-----BEGIN/.test(text) ? Buffer.from(text) : Buffer.from(text, 'base64')

/// App Store Connect's token: ES256, ten minutes.
export function token({ APP_STORE_KEY_ID: kid, APP_STORE_ISSUER_ID: iss, APP_STORE_KEY_P8: p8 }, now = Date.now()) {
  const part = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const iat = Math.floor(now / 1000)
  const body = `${part({ alg: 'ES256', kid: kid.trim(), typ: 'JWT' })}.${part({ iss: iss.trim(), iat, exp: iat + 600, aud: 'appstoreconnect-v1' })}`
  return `${body}.${sign('sha256', Buffer.from(body), { key: createPrivateKey(file(p8)), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
}

/// One GET. The only request this file makes to Apple's API: it can change nothing there.
export function reader(env, fetcher = fetch) {
  const bearer = token(env)
  return async (path, query = {}) => {
    const url = new URL(`https://api.appstoreconnect.apple.com/v1/${path}`)
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value)
    const answer = await fetcher(url, { headers: { authorization: `Bearer ${bearer}` }, signal: AbortSignal.timeout(30_000) })
    const body = await answer.json().catch(() => ({}))
    // Apple's error code is a fixed word. Its text can name people: `errors` is for mac-profiles.mjs, which takes those out.
    if (!answer.ok) throw Object.assign(new Error(`App Store Connect answered ${answer.status}`), { status: answer.status, code: String(body.errors?.[0]?.code ?? '').replace(/[^A-Z0-9_.]/g, ''), request: `GET /v1/${path}`, errors: body.errors })
    return body.data
  }
}

/// -1, 0 or 1. Build numbers are up to three integers with dots between them.
export function compare(a, b) {
  const [x, y] = [a, b].map(v => v.split('.').map(Number))
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1
  return 0
}

const recordOf = async get => (await get('apps', { 'filter[bundleId]': BUNDLE_ID, limit: 200 })).find(a => a.attributes.bundleId === BUNDLE_ID)

/// The highest build number uploaded, or null.
async function highest(get, record) {
  const builds = await get('builds', { 'filter[app]': record.id, 'filter[preReleaseVersion.platform]': 'IOS', sort: '-uploadedDate', limit: 200 })
  return builds.map(b => b.attributes.version).sort(compare).at(-1) ?? null
}

export async function guard(get, build) {
  if (!/^\d+(\.\d+){0,2}$/.test(build)) throw new Error(`"${build}" is no build number`)
  const record = await recordOf(get)
  if (!record) throw new Error(`There is no app record for ${BUNDLE_ID}`)
  const last = await highest(get, record)
  if (last !== null && compare(build, last) <= 0) throw new Error(`Build ${build} is not above ${last}, which is already uploaded. Start a new run instead of running this one again.`)
  return last
}

/// The certificate in the .p12. OpenSSL reads it: Node can't.
export function certificateIn({ IOS_CERTIFICATE, IOS_CERTIFICATE_PASSWORD = '' }) {
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP ?? process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-p12-'))
  try {
    const p12 = join(dir, 'c.p12')
    writeFileSync(p12, Buffer.from(IOS_CERTIFICATE, 'base64'), { mode: 0o600 })
    const read = extra => execFileSync('openssl', ['pkcs12', '-in', p12, '-nokeys', '-clcerts', '-passin', 'env:FC_P12_PASSWORD', ...extra],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, FC_P12_PASSWORD: IOS_CERTIFICATE_PASSWORD } })
    let pem
    // Keychain Access exports with RC2, which OpenSSL 3 reads only with -legacy.
    try { pem = read([]) } catch { pem = read(['-legacy']) }
    return new X509Certificate(pem.slice(pem.indexOf('-----BEGIN CERTIFICATE')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

const day = date => new Date(date).toISOString().slice(0, 10)
const serial = text => text.toUpperCase().replace(/^0+/, '')

/// Every row of the check: what it looked at, how that stands, and what to do.
/// `stop` rows are what an upload can't work without.
export async function check(env, { fetcher = fetch, now = Date.now() } = {}) {
  const rows = []
  const row = (what, state, says) => rows.push({ what, state, says })
  const missing = ['APP_STORE_KEY_ID', 'APP_STORE_ISSUER_ID', 'APP_STORE_KEY_P8', 'APPLE_TEAM_ID'].filter(name => !env[name]?.trim())
  if (missing.length) row('Secrets', 'stop', `Not set in the release environment: ${missing.join(', ')}`)

  let get = null
  if (!missing.length) {
    try {
      const read = reader(env, fetcher)
      await read('apps', { limit: 1 })
      get = read
      row('App Store Connect key', 'ok', 'Works')
    } catch (e) {
      row('App Store Connect key', 'stop',
        e.status === 401 ? 'Refused: it was revoked, or its ID, issuer ID and .p8 don’t belong together. Make a new Admin key'
          : /AGREEMENT/.test(e.code ?? '') ? 'Apple wants an agreement signed first. The Account Holder signs it at developer.apple.com/account'
          : e.status ? `App Store Connect answered ${e.status}${e.code ? ` (${e.code})` : ''}`
          : e.name === 'TimeoutError' || e.message === 'fetch failed' ? 'App Store Connect could not be reached. Try again'
          : 'APP_STORE_KEY_P8 is not a private key')
    }
  }
  /// One look at Apple's side. A failure is said in its own row, and the rest go on.
  const look = async (what, run) => {
    if (!get) return row(what, 'unknown', 'Not looked at: the App Store Connect key has to work first')
    try { await run() } catch (e) { row(what, 'unknown', e.status ? `App Store Connect answered ${e.status}${e.code ? ` (${e.code})` : ''}` : 'Could not be read') }
  }
  await look('The key’s role', async () => {
    try {
      await get('users', { limit: 1 })
      row('The key’s role', 'ok', 'It can read the team’s users, as an Admin key can. Apple signs App Store builds for Admin keys only')
    } catch (e) {
      if (e.status !== 403) throw e
      row('The key’s role', 'stop', 'It can’t read the team’s users, so it is not an Admin key. Signing would fail with “Cloud signing permission error”. Make a new Admin key')
    }
  })

  // The old lane's certificate. Apple's cloud signing doesn't use it, so nothing here stops an upload.
  if (!env.IOS_CERTIFICATE) row('Certificate (IOS_CERTIFICATE)', 'info', 'Not set. The upload doesn’t use it')
  else {
    let cert = null
    try { cert = certificateIn(env) } catch { row('Certificate (IOS_CERTIFICATE)', 'info', 'Can’t be opened with IOS_CERTIFICATE_PASSWORD. The upload doesn’t use it') }
    if (cert) {
      const kind = /CN=((?:Apple|iPhone) (?:Development|Distribution|Developer))\b/.exec(cert.subject)?.[1] ?? 'Unknown kind'
      const until = Date.parse(cert.validTo)
      let listed = 'Apple’s list wasn’t read'
      if (get) try {
        const found = (await get('certificates', { limit: 200 })).some(c => serial(c.attributes.serialNumber ?? '') === serial(cert.serialNumber))
        listed = found ? 'On Apple’s list' : 'Not on Apple’s list: revoked, or another team’s'
      } catch { /* said as not read */ }
      const state = until < now ? `Expired on ${day(until)}` : `In date until ${day(until)}`
      row('Certificate (IOS_CERTIFICATE)', until > now && listed === 'On Apple’s list' ? 'ok' : 'info', `${kind}. ${state}. ${listed}. The upload doesn’t use it`)
    }
  }

  let capabilities = null
  let bundle // null when Apple has none, undefined when that isn't known
  await look('Bundle ID', async () => {
    bundle = (await get('bundleIds', { 'filter[identifier]': BUNDLE_ID, limit: 200 })).find(b => b.attributes.identifier === BUNDLE_ID) ?? null
    if (!bundle) return row('Bundle ID', 'stop', `${BUNDLE_ID} is not registered`)
    row('Bundle ID', 'ok', `${BUNDLE_ID} is registered`)
  })
  // The extension needs no capability, so Apple's tool can register it on the way, with the Admin key.
  await look('Notification extension', async () => {
    const there = (await get('bundleIds', { 'filter[identifier]': EXTENSION_ID, limit: 200 })).some(b => b.attributes.identifier === EXTENSION_ID)
    row('Notification extension', there ? 'ok' : 'info', there ? `${EXTENSION_ID} is registered` : `${EXTENSION_ID} is not registered yet. The upload has Apple register it`)
  })
  // The sign job refuses an app that lost an entitlement, so a missing one stops the upload.
  if (bundle !== null) await look('Capabilities the app claims', async () => {
    if (!bundle) return row('Capabilities the app claims', 'unknown', 'Not looked at: the bundle ID could not be read')
    capabilities = (await get(`bundleIds/${bundle.id}/bundleIdCapabilities`)).map(c => c.attributes.capabilityType)
    const wants = [['PUSH_NOTIFICATIONS', 'Push Notifications', 'aps-environment'], ['ASSOCIATED_DOMAINS', 'Associated Domains', 'com.apple.developer.associated-domains']]
      .filter(([type, , key]) => key in claims() && !capabilities.includes(type)).map(([, name]) => name)
    row('Capabilities the app claims', wants.length ? 'stop' : 'ok', wants.length ? `Turn on for the bundle ID: ${wants.join(', ')}` : 'All on')
  })

  const domains = app.ios.associatedDomains ?? []
  const named = await Promise.all(HOSTS.map(async host => {
    try {
      const answer = await fetcher(`https://${host}/.well-known/apple-app-site-association`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
      const apps = answer.status === 200 ? (await answer.json()).webcredentials?.apps ?? [] : []
      return `${host}: ${apps.includes(`${env.APPLE_TEAM_ID?.trim()}.${BUNDLE_ID}`) ? 'names this app' : answer.status === 200 ? 'does not name this app' : 'serves no file'}`
    } catch { return `${host}: could not be read` }
  }))
  row('Associated domain (for passkeys)', domains.length && !(capabilities?.includes('ASSOCIATED_DOMAINS') && named.some(n => n.endsWith('names this app'))) ? 'todo' : domains.length ? 'ok' : 'info',
    `${domains.length ? `The app claims ${domains.join(', ')}` : 'The app claims none yet'}. ${capabilities ? `The capability is ${capabilities.includes('ASSOCIATED_DOMAINS') ? 'on' : 'off'}. ` : ''}${named.join('. ')}`)

  await look('Profile', async () => {
    if (bundle === undefined) return row('Profile', 'unknown', 'Not looked at: the bundle ID could not be read')
    if (!bundle) return row('Profile', 'info', 'None: there is no bundle ID')
    const store = (await get(`bundleIds/${bundle.id}/profiles`, { limit: 200 })).map(p => p.attributes)
      .filter(p => p.profileType === 'IOS_APP_STORE' && p.profileState === 'ACTIVE' && Date.parse(p.expirationDate) > now)
    row('Profile', store.length ? 'ok' : 'info', store.length ? `An App Store profile is in date until ${day(Math.max(...store.map(p => Date.parse(p.expirationDate))))}` : 'No App Store profile in date. The upload has Apple make one')
  })

  await look('App record', async () => {
    const record = await recordOf(get)
    if (!record) return row('App record', 'stop', `None for ${BUNDLE_ID}. Only you can make it, in App Store Connect: Apps, +, New App`)
    row('App record', 'ok', `There is one for ${BUNDLE_ID}`)
    await look('Highest build uploaded', async () => row('Highest build uploaded', 'info', await highest(get, record) ?? 'None'))
    await look('Internal testing', async () => {
      const groups = (await get('betaGroups', { 'filter[app]': record.id, limit: 200 })).map(g => g.attributes).filter(g => g.isInternalGroup)
      const all = groups.filter(g => g.hasAccessToAllBuilds).length
      row('Internal testing', all ? 'ok' : 'todo', all ? 'A group gets every build by itself'
        : groups.length ? 'There is a group, but it doesn’t get builds by itself. After an upload, add the build to it' : 'No group yet. Make one with automatic distribution on, and add yourself')
    })
  })
  return rows
}

const WORDS = { ok: '✅', info: 'ℹ️', todo: '⚠️ To do', stop: '❌ Stops the upload', unknown: '❔ Not known' }
/// What has to be known before an upload is worth a Mac's hour.
const NEEDED = ['App Store Connect key', 'The key’s role', 'Bundle ID', 'Capabilities the app claims', 'App record', 'Highest build uploaded']

/// `stop`: an upload can't work. `unknown`: it could not be told. `ready`: neither.
export function verdict(rows) {
  if (rows.some(r => r.state === 'stop')) return 'stop'
  return NEEDED.every(what => rows.some(r => r.what === what && r.state !== 'unknown')) ? 'ready' : 'unknown'
}

export function summary(rows) {
  const stops = rows.filter(r => r.state === 'stop').length
  const unknown = NEEDED.filter(what => rows.some(r => r.what === what && r.state === 'unknown'))
  return [`### TestFlight check for ${BUNDLE_ID}`, '',
    { stop: `**Not ready to upload.** Fix the ${stops === 1 ? 'row' : 'rows'} marked ❌.`,
      unknown: `**It could not be told whether an upload would work.** Not known: ${unknown.join(', ')}. Run the check again.`,
      ready: '**Ready to upload.** Nothing below stops it.' }[verdict(rows)], '',
    '| | What | How it stands |', '|---|---|---|', ...rows.map(r => `| ${WORDS[r.state]} | ${r.what} | ${r.says} |`), ''].join('\n')
}

/// Whose Keychain groups they are: the team's, or Xcode's name for it where no team is known (the archive job).
const prefix = team => team?.trim() ? `${team.trim()}.` : '$(AppIdentifierPrefix)'

/// The entitlements the app is signed with. The archive is built by a job that
/// runs other people's code, so the list is made here, from app.json, and that
/// job checks prebuild wrote the same. Export turns `development` into `production`.
export function claims(team) {
  return {
    'keychain-access-groups': [prefix(team) + BUNDLE_ID, prefix(team) + NOTICES],
    ...(app.plugins.flat().includes('expo-notifications') ? { 'aps-environment': 'development' } : {}),
    ...(app.ios.associatedDomains?.length ? { 'com.apple.developer.associated-domains': app.ios.associatedDomains } : {}),
  }
}

/// The notification extension's: the notice keys' Keychain group, and nothing else of the app's.
export const extensionClaims = team => ({ 'keychain-access-groups': [prefix(team) + NOTICES] })

export function plist(value) {
  const text = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  const node = v => typeof v === 'boolean' ? `<${v}/>` : Array.isArray(v) ? `<array>${v.map(node).join('')}</array>`
    : typeof v === 'object' ? `<dict>${Object.entries(v).map(([k, x]) => `<key>${text(k)}</key>${node(x)}`).join('')}</dict>` : `<string>${text(v)}</string>`
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">${node(value)}</plist>\n`
}

export const exportOptions = team => ({
  method: 'app-store-connect', destination: 'export', signingStyle: 'automatic', teamID: team.trim(),
  // The build number is ours (testflight.yml), and the build can go to internal testers and nowhere else.
  manageAppVersionAndBuildNumber: false, testFlightInternalTestingOnly: true, uploadSymbols: true,
})

/// What is wrong with a signed app's entitlements, one line each.
export function signedFaults(signed, team) {
  return [
    signed['get-task-allow'] && 'The app is signed for development',
    'keychain-access-groups' in signed && !sameGroups(signed, claims(team)) && 'The app is signed for other Keychain groups than it claims',
    'aps-environment' in claims() && 'aps-environment' in signed && signed['aps-environment'] !== 'production' && 'The signed app would get its notifications from Apple’s test servers',
    signed['application-identifier'] !== `${team.trim()}.${BUNDLE_ID}` && 'The app is signed as another app, or for another team',
    ...Object.keys(claims(team)).filter(key => !(key in signed)).map(key => `The signed app lost its ${key} entitlement: turn that capability on for the bundle ID`),
  ].filter(Boolean)
}

const sameGroups = (signed, claimed) => JSON.stringify(signed['keychain-access-groups']) === JSON.stringify(claimed['keychain-access-groups'])

/// The same for its extension, which may hold nothing it doesn't claim: it is handed every push.
export function extensionFaults(signed, team) {
  const own = ['application-identifier', 'com.apple.developer.team-identifier', 'get-task-allow', 'beta-reports-active', 'keychain-access-groups']
  return [
    signed['get-task-allow'] && 'The notification extension is signed for development',
    signed['application-identifier'] !== `${team.trim()}.${EXTENSION_ID}` && 'The notification extension is signed as another app, or for another team',
    !sameGroups(signed, extensionClaims(team)) && 'The notification extension is signed for other Keychain groups than it claims',
    ...Object.keys(signed).filter(key => !own.includes(key)).map(key => `The notification extension is signed with ${key.replace(/[^A-Za-z0-9.-]/g, '')}, which it does not claim`),
  ].filter(Boolean)
}

async function main([command, argument, which]) {
  const env = process.env
  if (command === 'check') {
    const rows = await check(env)
    const text = summary(rows)
    process.stdout.write(text)
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text)
    return verdict(rows) === 'ready' ? 0 : 1
  }
  if (command === 'guard') { console.log(`Highest build uploaded: ${await guard(reader(env), argument) ?? 'none'}. This one: ${argument}`); return 0 }
  if (command === 'write-key') {
    const id = env.APP_STORE_KEY_ID.trim()
    if (!/^[A-Za-z0-9]+$/.test(id)) throw new Error('APP_STORE_KEY_ID is not a key ID')
    mkdirSync(argument, { recursive: true, mode: 0o700 })
    writeFileSync(join(argument, `AuthKey_${id}.p8`), file(env.APP_STORE_KEY_P8), { mode: 0o600 })
    return 0
  }
  if (command === 'entitlements') { process.stdout.write(plist((argument === 'extension' ? extensionClaims : claims)(env.APPLE_TEAM_ID))); return 0 }
  if (command === 'export-options') { process.stdout.write(plist(exportOptions(env.APPLE_TEAM_ID))); return 0 }
  if (command === 'signed') {
    let signed
    // JSON.parse's own message quotes what it read.
    try { signed = JSON.parse(readFileSync(argument, 'utf8')) } catch { throw new Error(`The signed ${which === 'extension' ? 'extension' : 'app'}’s entitlements could not be read`) }
    const faults = (which === 'extension' ? extensionFaults : signedFaults)(signed, env.APPLE_TEAM_ID)
    for (const fault of faults) console.log(`::error::${fault}`)
    return faults.length ? 1 : 0
  }
  console.error('testflight.mjs check | guard BUILD | write-key DIR | entitlements [extension] | export-options | signed FILE [extension]')
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Only the message: a stack or a cause could carry more than was meant.
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, e => { console.error(e.message); process.exitCode = 1 })
}
