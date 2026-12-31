#!/usr/bin/env node
// Makes the Mac app's two Developer ID profiles at Apple, where there is none (ov-2298): mac-app.yml's `profiles` action.
//
// It is a file of its own so that what `check` and `build` run has no request that could change anything. The one here
// that can is POST /v1/profiles. It makes no certificate, key, bundle ID or capability, and deletes nothing: a profile
// with a fault is named, and the owner deletes it.
//
// The logs are public. Apple's own words are printed when it refuses, without this team's secrets and names.

import { X509Certificate } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { certificateOf, check, profilesFor, ready, SECRETS, summary, TARGETS, TYPES } from './mac-app.mjs'
import { reader, token } from './testflight.mjs'

/// A reason to stop, in words fit to print. Any other error's message is not printed.
class Stop extends Error {}

const BY_HAND = 'The owner can make the profile by hand: reports/ov-2264/README.md, “By hand”'

/// Apple's text on one line, with nothing of ours in it that isn't public, nor anything that looks like a key or a token.
export function clean(text, hide = []) {
  let said = String(text ?? '').replace(/[\p{Cc}\s]+/gu, ' ')
  for (const word of hide.map(w => w?.trim()).filter(w => w?.length > 2).sort((a, b) => b.length - a.length)) said = said.replace(new RegExp(RegExp.escape(word), 'gi'), '[hidden]')
  return said.replace(/\S+@\S+/g, '[hidden]').replace(/[\w+/=-]{40,}(\.[\w-]+)*/g, '[hidden]').replace(/::/g, ': :').replace(/[`|<>]/g, ' ').trim().slice(0, 600)
}

/// What Apple's words may not carry into a public log: the team, the key's names, and whose certificate it is.
const hidden = (env, certificate) => [env.APPLE_TEAM_ID, env.APP_STORE_KEY_ID, env.APP_STORE_ISSUER_ID, env.APPLE_ID, env.MACOS_SIGN_IDENTITY,
  ...[env.MACOS_SIGN_IDENTITY ?? '', ...(certificate?.subject ?? '').split('\n').filter(line => /^(CN|O)=/.test(line)).map(line => line.slice(line.indexOf('=') + 1))]
    .flatMap(name => [name, name.replace(/^Developer ID Application:\s*/, '').replace(/\s*\([A-Z0-9]+\)\s*$/, '')])]

/// Which request, then Apple's status, code and words.
function refusal({ request, status, errors }, hide) {
  const said = (Array.isArray(errors) ? errors : []).map(e => [clean(e.code, hide), clean([e.title, e.detail].filter(Boolean).join(' '), hide)].filter(Boolean).join(': '))
  return `Apple refused ${request} with ${status}. ${said.join(' / ') || 'It gave no reason'}`
}

/// The one request that makes something.
async function make(env, fetcher, { name, type, bundle, certificate }) {
  const request = `POST /v1/profiles (${type}, for ${bundle.attributes.identifier})`
  let answer
  try {
    answer = await fetcher('https://api.appstoreconnect.apple.com/v1/profiles', {
      method: 'POST', headers: { authorization: `Bearer ${token(env)}`, 'content-type': 'application/json' }, signal: AbortSignal.timeout(60_000),
      body: JSON.stringify({ data: { type: 'profiles', attributes: { name, profileType: type },
        relationships: { bundleId: { data: { type: 'bundleIds', id: bundle.id } }, certificates: { data: [{ type: 'certificates', id: certificate.id }] } } } }),
    })
  } catch { throw new Stop(`Apple didn’t answer ${request}, so the profile may or may not be made. Run this again: it looks first`) }
  if (answer.ok) return
  const body = await answer.json().catch(() => ({}))
  throw Object.assign(new Error('refused'), { request, status: answer.status, errors: body?.errors })
}

/// Whether what Apple refused is the profile's type, and so whether the other type is worth asking for.
const typeRefused = e => [400, 409, 422].includes(e.status) && Array.isArray(e.errors) && e.errors.some(x => /profileType/.test(`${x.source?.pointer} ${x.detail}`))

/// Makes what is missing, and says each step to `say`. True when nothing stopped it.
export async function makeProfiles(env, { fetcher = fetch, now = Date.now(), say = console.log } = {}) {
  let hide = hidden(env)
  try {
    const missing = SECRETS.filter(name => !env[name]?.trim())
    if (missing.length) throw new Stop(`Not set in the release environment: ${missing.join(', ')}`)
    let mine
    try { mine = certificateOf(env) } catch { throw new Stop('MACOS_CERTIFICATE can’t be opened with its password') }
    hide = hidden(env, mine)
    let get
    try { get = reader(env, fetcher) } catch { throw new Stop('APP_STORE_KEY_P8 is not a private key') }

    // Both are looked at before either is made.
    const wanted = [], faulty = []
    for (const [short, id, extension] of TARGETS) {
      const { bundle, found } = await profilesFor(get, id, { team: env.APPLE_TEAM_ID, certificate: mine, extension, now })
      if (!bundle) throw new Stop(`${id} is not registered at Apple, and this registers nothing`)
      if (!found.length) wanted.push({ short, id, bundle })
      else if (!found[0].faults.length) say(`There is a good profile for ${id}. None made`)
      else faulty.push(...found.map(p => `“${clean(p.name, hide)}”, for ${id}, ${p.faults.join('. It ')}`))
    }
    if (faulty.length) throw new Stop(`Nothing was made, as a profile there has a fault, and this deletes none. ${faulty.join('. ')}. Delete it at developer.apple.com, Profiles, then run this again`)
    if (!wanted.length) return true

    const certificate = (await get('certificates', { 'filter[certificateType]': 'DEVELOPER_ID_APPLICATION,DEVELOPER_ID_APPLICATION_G2', limit: 200 })).find(c => {
      try { return new X509Certificate(Buffer.from(c.attributes.certificateContent, 'base64')).fingerprint256 === mine.fingerprint256 } catch { return false }
    })
    if (!certificate) throw new Stop('Apple lists no Developer ID Application certificate that matches the one in MACOS_CERTIFICATE, so no profile was made')
    if (!(Date.parse(mine.validTo) > now)) throw new Stop('The certificate in MACOS_CERTIFICATE has expired, so no profile was made')

    for (const { short, id, bundle } of wanted) {
      // Apple refuses a name it has seen, a dead profile's too. Letters, digits and spaces are safe in one.
      const name = `Far Cooler Mac ${short} ${new Date(now).toISOString().slice(0, 19).replace(/\D/g, '')}`
      for (const type of TYPES) {
        try { await make(env, fetcher, { name, type, bundle, certificate }) } catch (e) {
          if (type === TYPES.at(-1) || !typeRefused(e)) throw e
          say(`${refusal(e, hide)}. Trying ${TYPES.at(-1)}`)
          continue
        }
        say(`Made “${name}” for ${id} (${type})`)
        break
      }
    }
    return true
  } catch (e) {
    say(`::error::${e instanceof Stop ? e.message : e.status ? `${refusal(e, hide)}. ${BY_HAND}` : 'Apple’s answer could not be had or read. Run this again'}`)
    return false
  }
}

async function main() {
  const env = process.env, said = []
  const done = await makeProfiles(env, { say: line => { console.log(line); said.push(`- ${line.replace('::error::', '❌ ')}`) } })
  const rows = await check(env), text = summary(rows)
  process.stdout.write(`\n${text}`)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `### The two profiles\n\n${said.join('\n')}\n\n${text}`)
  return done && ready(rows) ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(code => { process.exitCode = code }, () => { console.error('::error::The check could not be finished. Run this again'); process.exitCode = 1 })
}
