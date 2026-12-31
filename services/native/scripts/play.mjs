#!/usr/bin/env node
// The number the next Android build goes to Play with (ov-2266): the commit
// count, or one above the highest Play has if that is more, as it is for a
// second run on one commit. Play refuses any versionCode not above them all.
//
//   PLAY_SERVICE_ACCOUNT_JSON=… node scripts/play.mjs number <package> <commit count>
//
// Writes `code=N` to $GITHUB_OUTPUT. It reads Play through an edit that it
// throws away, so it changes nothing. It never prints the key or the token.

import { createSign } from 'node:crypto'
import { appendFileSync } from 'node:fs'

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

/// The highest versionCode Play holds for `pkg`, in any bundle, APK or track; 0 with none.
export async function highest(pkg, access, fetch) {
  const call = async (path, method = 'GET') => {
    const answer = await fetch(`${API}/${pkg}/edits${path}`, { method, headers: { authorization: `Bearer ${access}` } })
    const said = method === 'DELETE' ? {} : await answer.json().catch(() => ({}))
    if (!answer.ok) throw new Error(`Play refused ${method} edits${path} for ${pkg}: ${answer.status} ${said.error?.message ?? ''}`.trim())
    return said
  }
  const { id } = await call('', 'POST')
  try {
    const { bundles = [] } = await call(`/${id}/bundles`)
    const { apks = [] } = await call(`/${id}/apks`)
    const { tracks = [] } = await call(`/${id}/tracks`)
    const codes = [...bundles, ...apks].map(b => b.versionCode).concat(tracks.flatMap(t => t.releases ?? []).flatMap(r => r.versionCodes ?? []))
    return Math.max(0, ...codes.map(Number))
  } finally {
    await call(`/${id}`, 'DELETE').catch(() => {}) // An edit left behind expires.
  }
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
  if (command !== 'number' || !pkg || !commits) {
    console.error('usage: play.mjs number <package> <commit count>')
    process.exit(2)
  }
  try {
    const has = await highest(pkg, await token(process.env.PLAY_SERVICE_ACCOUNT_JSON ?? '', fetch), fetch)
    const code = next(Number(commits), has)
    console.log(`Play's highest versionCode for ${pkg} is ${has}; this build is ${code}`)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `code=${code}\n`)
  } catch (e) {
    console.error(`::error::${e.message}`)
    process.exit(1)
  }
}
