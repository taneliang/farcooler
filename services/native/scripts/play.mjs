#!/usr/bin/env node
// The number the next Android build goes to Play with (ov-2266): the commit
// count, or one above the highest Play has if that is more, as it is for a
// second run on one commit. Play refuses any versionCode not above them all.
//
//   PLAY_SERVICE_ACCOUNT_JSON=… node scripts/play.mjs number <package> <commit count>
//
// Writes `code=N` to $GITHUB_OUTPUT.
//
// And the certificate Play signs what phones install with (ov-2317), for
// proto/android-apps.json, which decides whose passkeys count:
//
//   PLAY_SERVICE_ACCOUNT_JSON=… node scripts/play.mjs certificate <package>
//
// It is public. It is written as a notice, which anyone can read on the run.
//
// Both read Play through an edit that is thrown away, so they change nothing,
// and neither prints the key or the token.

import { createSign } from 'node:crypto'
import { appendFileSync, readFileSync } from 'node:fs'

const TOKEN = 'https://oauth2.googleapis.com/token'
const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications'
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher'
const MOST = 2_100_000_000 // Play's largest versionCode.

const b64url = value => Buffer.from(value).toString('base64url')

/// An access token for the service account `json`.
export async function token(json, fetch, now = Date.now()) {
  let account
  // JSON.parse's own message quotes what it read, which here is the key.
  try { account = JSON.parse(json) } catch { throw new Error('PLAY_SERVICE_ACCOUNT_JSON is not JSON') }
  if (!account?.client_email || !account.private_key) throw new Error('PLAY_SERVICE_ACCOUNT_JSON has no client_email and private_key')
  const at = Math.floor(now / 1000)
  const body = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: TOKEN, iat: at, exp: at + 600 }))}`
  const signed = `${body}.${createSign('RSA-SHA256').update(body).sign(account.private_key, 'base64url')}`
  const answer = await fetch(TOKEN, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signed }) })
  const said = await answer.json().catch(() => ({}))
  if (!answer.ok || !said.access_token) throw new Error(`Google gave no token (${answer.status} ${said.error ?? ''} ${said.error_description ?? ''})`.trim())
  return said.access_token
}

async function call(pkg, access, fetch, path, method = 'GET') {
  const answer = await fetch(`${API}/${pkg}/${path}`, { method, headers: { authorization: `Bearer ${access}` } })
  const said = method === 'DELETE' ? {} : await answer.json().catch(() => ({}))
  if (!answer.ok) throw new Error(`Play refused ${method} ${path} for ${pkg}: ${answer.status} ${said.error?.message ?? ''}`.trim())
  return said
}

/// What `read` makes of `pkg` through an edit, which is then thrown away.
async function reading(pkg, access, fetch, read) {
  const { id } = await call(pkg, access, fetch, 'edits', 'POST')
  try {
    return await read(path => call(pkg, access, fetch, `edits/${id}/${path}`))
  } finally {
    await call(pkg, access, fetch, `edits/${id}`, 'DELETE').catch(() => {}) // An edit left behind expires.
  }
}

/// The highest versionCode Play holds for `pkg`, in any bundle, APK or track; 0 with none.
export const highest = (pkg, access, fetch) => reading(pkg, access, fetch, async get => {
  const { bundles = [] } = await get('bundles')
  const { apks = [] } = await get('apks')
  const { tracks = [] } = await get('tracks')
  const codes = [...bundles, ...apks].map(b => b.versionCode).concat(tracks.flatMap(t => t.releases ?? []).flatMap(r => r.versionCodes ?? []))
  return Math.max(0, ...codes.map(Number))
})

/// A certificate's SHA-256 as android-apps.json has it, `AB:CD:…`. Google doesn't
/// document how its API writes one, so this takes hex, with colons or without, or base64.
export function fingerprint(hash) {
  const said = String(hash ?? '')
  const hex = said.replaceAll(':', '')
  const bytes = /^[0-9a-f]{64}$/i.test(hex) ? Buffer.from(hex, 'hex') : /^[\w+/-]{43}=?$/.test(said) ? Buffer.from(said, 'base64') : null
  if (!bytes) throw new Error(`Play's certificateSha256Hash is not a SHA-256: ${JSON.stringify(hash)}`)
  return bytes.toString('hex').toUpperCase().match(/../g).join(':')
}

/// The certificates Play signs the APKs of `pkg`'s newest bundle with: one, or
/// more once the signing key has been upgraded.
export async function certificates(pkg, access, fetch) {
  const { bundles = [] } = await reading(pkg, access, fetch, get => get('bundles'))
  const code = Math.max(0, ...bundles.map(b => Number(b.versionCode)))
  if (!code) throw new Error(`Play has no bundle of ${pkg}: upload one first`)
  const { generatedApks = [] } = await call(pkg, access, fetch, `generatedApks/${code}`)
  const prints = [...new Set(generatedApks.map(of => fingerprint(of.certificateSha256Hash)))]
  if (!prints.length) throw new Error(`Play has made no APKs of ${pkg} ${code} yet: try again in a few minutes`)
  return { code, prints }
}

/// The versionCode to build with.
export function next(commits, has) {
  if (!Number.isInteger(commits) || commits < 1) throw new Error(`the commit count is not a positive number: ${commits}`)
  const code = Math.max(commits, has + 1)
  if (!Number.isInteger(code) || code > MOST) throw new Error(`versionCode ${code} is not one Play takes`)
  return code
}

if (import.meta.main) {
  const [command, pkg, commits] = process.argv.slice(2)
  if (!pkg || !(command === 'certificate' || (command === 'number' && commits))) {
    console.error('usage: play.mjs number <package> <commit count> | certificate <package>')
    process.exit(2)
  }
  try {
    const access = await token(process.env.PLAY_SERVICE_ACCOUNT_JSON ?? '', fetch)
    if (command === 'certificate') {
      const { code, prints } = await certificates(pkg, access, fetch)
      const { hosts } = JSON.parse(readFileSync(new URL('../../../proto/android-apps.json', import.meta.url), 'utf8'))
      const listed = Object.values(hosts).flat().filter(app => app.package === pkg).flatMap(app => app.sha256_cert_fingerprints)
      for (const print of prints) console.log(`::notice title=${pkg}'s certificate::${print} signs ${pkg} ${code}. proto/android-apps.json ${listed.includes(print) ? 'lists it' : 'does not list it'}.`)
    } else {
      const has = await highest(pkg, access, fetch)
      const code = next(Number(commits), has)
      console.log(`Play's highest versionCode for ${pkg} is ${has}; this build is ${code}`)
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `code=${code}\n`)
    }
  } catch (e) {
    console.error(`::error::${e.message}`)
    process.exit(1)
  }
}
