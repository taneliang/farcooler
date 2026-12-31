#!/usr/bin/env node
// What mac-app.yml asks Apple, and what the Mac app is signed with (ov-2264). As testflight.mjs, whose parts it uses:
// Node's own modules only, no request that could change anything at Apple, and no name, secret or answer of Apple's printed.
//
//   mac-app.mjs check                      can the app be signed? Read-only
//   mac-app.mjs profiles DIR               the two profiles, as app.provisionprofile and notify.provisionprofile
//   mac-app.mjs entitlements DIR [extension]  what the app, or its notification extension, claims, as a plist
//   mac-app.mjs signed FILE DIR [extension]   exit 1 unless the entitlements it is signed with (as JSON) are those
//   mac-app.mjs updates [PLIST]            whether it updates itself, in words; with PLIST, written into it
//
// DIR holds the profiles. mac-profiles.mjs makes them at Apple (ov-2298), or the owner by hand, and this reads them from
// there, so nothing has to be copied into a secret and none is ever made here.
//
// "Developer ID" is how an app reaches a Mac outside the App Store. An app signed so may claim the Keychain groups, push
// and associated domains only with a profile inside it that allows them. Without one, macOS stops it as it opens.

import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { BUNDLE_ID, certificateIn, claims as phoneClaims, EXTENSION_ID, extensionClaims as phoneExtensionClaims, plist, reader } from './testflight.mjs'

const HOST = 'app.canary.farcooler.com'
/// Apple's names for a Developer ID profile. The first is what a Catalyst app is meant to have.
export const TYPES = ['MAC_CATALYST_APP_DIRECT', 'MAC_APP_DIRECT']
const IDS = ['com.apple.application-identifier', 'application-identifier']
const TEAM_ID = 'com.apple.developer.team-identifier'
const PUSH = 'com.apple.developer.aps-environment'
const DOMAINS = 'com.apple.developer.associated-domains'
const GROUPS = 'keychain-access-groups'
export const SECRETS = ['APP_STORE_KEY_ID', 'APP_STORE_ISSUER_ID', 'APP_STORE_KEY_P8', 'APPLE_TEAM_ID', 'MACOS_CERTIFICATE', 'MACOS_CERTIFICATE_PASSWORD', 'MACOS_SIGN_IDENTITY', 'APPLE_ID', 'APPLE_APP_PASSWORD']

/// What a Developer ID build can't have, for the run's summary. The first is Apple's rule for every Mac. The rest are the
/// rows of Apple's table of capabilities with no mark under Developer ID (reports/ov-2264/README.md).
export const NEVER = [
  'App Attest, which no Mac has: a runner can’t be shown the session key is in hardware, so your passkey renews it every 7 days',
  'Sign in with Apple, In-App Purchase, WeatherKit, HomeKit, Game Center and Shared with You: the app uses none of them',
  'TestFlight’s own updates: a new version is a new download until the app updates itself',
]

/// A profile's contents. Apple wraps a property list in a signature, which openssl opens and Python reads.
export function readProfile(bytes) {
  const list = execFileSync('openssl', ['cms', '-verify', '-noverify', '-inform', 'DER'], { input: bytes, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 24 })
  const json = execFileSync('python3', ['-I', '-c', `import base64, json, plistlib, sys
print(json.dumps(plistlib.loads(sys.stdin.buffer.read()), default=lambda v: base64.b64encode(v).decode() if isinstance(v, bytes) else v.isoformat() + 'Z'))`], { input: list, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 1 << 24 })
  return JSON.parse(json)
}

/// The Mac's names for the iPhone app's claims, for whatever identifiers the profile gives: Apple says a Catalyst app
/// has both, and an app may claim nothing its profile doesn't list.
const own = (id, team, profile) => ({ ...Object.fromEntries(IDS.filter(key => key in profile.Entitlements).map(key => [key, `${team.trim()}.${id}`])), [TEAM_ID]: team.trim() })

/// The app is not sandboxed: Developer ID doesn't ask for it, and it is one more thing to refuse a file or the network on
/// the first day. TestFlight does ask for it.
export function claims(team, profile) {
  const phone = phoneClaims(team)
  return {
    ...own(BUNDLE_ID, team, profile),
    [GROUPS]: phone[GROUPS],
    ...('aps-environment' in phone ? { [PUSH]: 'production' } : {}),
    ...(DOMAINS in phone ? { [DOMAINS]: phone[DOMAINS] } : {}),
    // The hardened runtime, which notarisation asks for, keeps the camera from an app that doesn't claim it.
    'com.apple.security.device.camera': true,
  }
}

/// macOS runs no app extension outside the sandbox, whatever its app is.
export const extensionClaims = (team, profile) => ({
  ...own(EXTENSION_ID, team, profile), [GROUPS]: phoneExtensionClaims(team)[GROUPS], 'com.apple.security.app-sandbox': true,
})

/// What is wrong with a profile for `id`, one line each.
export function profileFaults(profile, { id, team, certificate, extension = false, now = Date.now() }) {
  const allows = profile.Entitlements ?? {}, whole = `${team.trim()}.${id}`, prefix = `${team.trim()}.`
  const ids = IDS.filter(key => key in allows)
  const groups = allows[GROUPS] ?? []
  const wanted = (extension ? phoneExtensionClaims : phoneClaims)(team)[GROUPS]
  return [
    (!ids.length || ids.some(key => allows[key] !== whole)) && `is not for ${id}`,
    !profile.ProvisionsAllDevices && 'is not a Developer ID profile',
    !(Date.parse(profile.ExpirationDate) > now) && 'has expired',
    !wanted.every(group => groups.includes(group) || groups.includes(`${prefix}*`)) && 'doesn’t allow the Keychain groups',
    !extension && allows[PUSH] !== 'production' && 'doesn’t allow push. Turn on Push Notifications for the bundle ID, then make the profile again',
    !extension && !(DOMAINS in allows) && 'doesn’t allow the associated domain. Turn on Associated Domains for the bundle ID, then make the profile again',
    certificate && !(profile.DeveloperCertificates ?? []).some(der => new X509Certificate(Buffer.from(der, 'base64')).fingerprint256 === certificate.fingerprint256) && 'is for another certificate than the one in MACOS_CERTIFICATE. Make it again and choose that one',
  ].filter(Boolean)
}

/// What is wrong with a signed app's entitlements, one line each. Every claim, and nothing more.
export function signedFaults(signed, claimed) {
  const same = key => JSON.stringify(signed[key]) === JSON.stringify(claimed[key])
  return [
    ...Object.keys(claimed).filter(key => !same(key)).map(key => key in signed ? `${key} is signed with another value` : `${key} is missing`),
    ...Object.keys(signed).filter(key => !(key in claimed)).map(key => `${key.replace(/[^A-Za-z0-9.-]/g, '')} is not claimed`),
  ]
}

export const certificateOf = env => certificateIn({ IOS_CERTIFICATE: env.MACOS_CERTIFICATE, IOS_CERTIFICATE_PASSWORD: env.MACOS_CERTIFICATE_PASSWORD })

/// Apple's record of `id`, and its active Developer ID profiles: each one's name, bytes, and what is wrong with it. One with
/// nothing wrong is first. The record is null when `id` is not registered.
export async function profilesFor(get, id, context) {
  const bundle = (await get('bundleIds', { 'filter[identifier]': id, limit: 200 })).find(b => b.attributes.identifier === id)
  if (!bundle) return { bundle: null, found: [] }
  const found = (await get(`bundleIds/${bundle.id}/profiles`, { limit: 200 })).map(p => p.attributes)
    .filter(p => TYPES.includes(p.profileType) && p.profileState === 'ACTIVE')
    .sort((a, b) => TYPES.indexOf(a.profileType) - TYPES.indexOf(b.profileType) || String(b.createdDate).localeCompare(String(a.createdDate)))
    .map(p => { const bytes = Buffer.from(p.profileContent, 'base64'); return { name: p.name, bytes, faults: profileFaults(readProfile(bytes), { ...context, id }) } })
  return { bundle, found: [...found.filter(p => !p.faults.length), ...found.filter(p => p.faults.length)] }
}

/// The best of them, or undefined.
const profileFor = async (...asked) => (await profilesFor(...asked)).found[0]

export const TARGETS = [['app', BUNDLE_ID, false], ['notify', EXTENSION_ID, true]]

/// Every row of the check. `stop` rows are what signing can't work without.
export async function check(env, { fetcher = fetch, now = Date.now() } = {}) {
  const rows = [], row = (what, ok, says) => rows.push({ what, ok, says })
  const missing = SECRETS.filter(name => !env[name]?.trim())
  row('Secrets', !missing.length, missing.length ? `Not set in the release environment: ${missing.join(', ')}` : 'All set. Whether Apple’s notary takes the login is known only when it is used')

  let certificate = null
  if (env.MACOS_CERTIFICATE) {
    try {
      certificate = certificateOf(env)
      const kind = /CN=Developer ID Application\b/.test(certificate.subject), until = Date.parse(certificate.validTo)
      row('Developer ID certificate', kind && until > now, !kind ? 'MACOS_CERTIFICATE holds another kind of certificate' : `${until > now ? 'In date until' : 'Expired on'} ${new Date(until).toISOString().slice(0, 10)}`)
    } catch { row('Developer ID certificate', false, 'MACOS_CERTIFICATE can’t be opened with its password') }
  }
  if (['APP_STORE_KEY_ID', 'APP_STORE_ISSUER_ID', 'APP_STORE_KEY_P8', 'APPLE_TEAM_ID'].every(name => env[name]?.trim())) {
    for (const [name, id, extension] of TARGETS) {
      const what = extension ? 'Profile for its notifications' : 'Profile for the app'
      try {
        const profile = await profileFor(reader(env, fetcher), id, { team: env.APPLE_TEAM_ID, certificate, extension, now })
        row(what, profile && !profile.faults.length, !profile ? `None for ${id}. Make it with this workflow’s “profiles” action`
          : profile.faults.length ? `The one for ${id} ${profile.faults.join('. It ')}` : `There is one for ${id}, and it allows what ${name === 'app' ? 'the app' : 'the extension'} claims`)
      } catch (e) { row(what, false, e.status ? `App Store Connect answered ${e.status}${e.code ? ` (${e.code})` : ''}` : 'Could not be read') }
    }
  }
  let named = false
  try {
    const answer = await fetcher(`https://${HOST}/.well-known/apple-app-site-association`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
    named = answer.status === 200 && ((await answer.json()).webcredentials?.apps ?? []).includes(`${env.APPLE_TEAM_ID?.trim()}.${BUNDLE_ID}`)
  } catch { /* said below */ }
  row('Passkeys’ list', named, named ? `${HOST} names this app` : `${HOST} doesn’t name this app, or could not be read. No passkey would work`)
  return rows
}

export const ready = rows => rows.every(r => r.ok)
export const summary = rows => ['### The Mac app: can it be signed?', '', ready(rows) ? '**Yes.** Nothing below stops it.' : '**Not yet.** Fix the rows marked ❌.', '',
  '| | What | How it stands |', '|---|---|---|', ...rows.map(r => `| ${r.ok ? '✅' : '❌'} | ${r.what} | ${r.says} |`), '',
  'What a build signed this way can’t have:', '', ...NEVER.map(text => `- ${text}`), ''].join('\n')

/// Sparkle's settings (mac/updates.json: `feed` and `key`, both public), or null while the owner has made no lasting key.
export function updates(file = resolve(import.meta.dirname, '../mac/updates.json')) {
  if (!existsSync(file)) return null
  const { feed, key } = JSON.parse(readFileSync(file, 'utf8'))
  if (!/^https:\/\//.test(feed ?? '') || Buffer.from(key ?? '', 'base64').length !== 32) throw new Error('mac/updates.json needs an https `feed` and an Ed25519 `key`')
  return { SUFeedURL: feed, SUPublicEDKey: key, SUEnableAutomaticChecks: true, SUAutomaticallyUpdate: false, SUShowReleaseNotes: false }
}

async function main([command, argument, second, third]) {
  const env = process.env
  if (command === 'check') {
    const rows = await check(env), text = summary(rows)
    process.stdout.write(text)
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text)
    return ready(rows) ? 0 : 1
  }
  if (command === 'profiles') {
    mkdirSync(argument, { recursive: true })
    for (const [name, id, extension] of TARGETS) {
      const profile = await profileFor(reader(env), id, { team: env.APPLE_TEAM_ID, certificate: certificateOf(env), extension })
      if (!profile || profile.faults.length) throw new Error(`The profile for ${id} ${profile ? profile.faults.join(', ') : 'is not there'}`)
      writeFileSync(join(argument, `${name}.provisionprofile`), profile.bytes)
    }
    return 0
  }
  const claimed = (dir, extension) => (extension ? extensionClaims : claims)(env.APPLE_TEAM_ID, readProfile(readFileSync(join(dir, `${extension ? 'notify' : 'app'}.provisionprofile`))))
  if (command === 'entitlements') { process.stdout.write(plist(claimed(argument, second === 'extension'))); return 0 }
  if (command === 'signed') {
    let signed
    try { signed = JSON.parse(readFileSync(argument, 'utf8')) } catch { throw new Error('The signed entitlements could not be read') }
    const faults = signedFaults(signed, claimed(second, third === 'extension'))
    for (const fault of faults) console.log(`::error::${third === 'extension' ? 'The notification extension' : 'The app'}: ${fault}`)
    return faults.length ? 1 : 0
  }
  if (command === 'updates') {
    const settings = updates()
    if (argument && settings) execFileSync('python3', ['-I', '-c', `import json, plistlib, sys
with open(sys.argv[1], 'rb') as f: info = plistlib.load(f)
info.update(json.loads(sys.argv[2]))
with open(sys.argv[1], 'wb') as f: plistlib.dump(info, f)`, argument, JSON.stringify(settings)])
    console.log(settings ? 'on' : 'off')
    return 0
  }
  console.error('mac-app.mjs check | profiles DIR | entitlements DIR [extension] | signed FILE DIR [extension] | updates [PLIST]')
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Only the message, as testflight.mjs.
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, e => { console.error(e.message.split('\n')[0]); process.exitCode = 1 })
}
