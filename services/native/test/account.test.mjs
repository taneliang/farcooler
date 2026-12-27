// The phone's sign-in to the account and its calls to the relay
// (src/account/relay.ts, ov-2022): PKCE through the browser sheet, one refresh
// at a time, and signing out. That no page is ever handed a token is held by
// test/remote.test.mjs and scripts/remote-walk.mjs.

import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { CANARY } from '../src/account/channel.ts'
import { Relay } from '../src/account/relay.ts'
import { saysFailure, saysStatus, saysWhy } from '../src/account/words.ts'
import { until } from './until.mjs'

const app = new URL('..', import.meta.url)
const text = path => readFileSync(new URL(path, app), 'utf8')

export function keeping(store = new Map()) {
  return { store, get: key => store.get(key) || null, set: (key, value) => void store.set(key, value), remove: key => void store.delete(key) }
}

/// A relay that takes `good` as its token and answers what `routes` says.
function setup({ kept = keeping(), browse, routes = {} } = {}) {
  const asked = []
  const server = { good: 'A1', refresh: 'R1', issued: 1 }
  const issue = () => {
    server.issued++
    Object.assign(server, { good: `A${server.issued}`, refresh: `R${server.issued}` })
    return { status: 200, body: { accessToken: server.good, refreshToken: server.refresh, userId: 'u1', email: 'o@example.com' } }
  }
  const relay = new Relay({
    kept, channel: CANARY, random: n => new Uint8Array(randomBytes(n)),
    browse: browse ?? (async (url, redirect) => `${redirect}?code=c%2F1&state=${new URL(url).searchParams.get('state')}`),
    async fetch(url, init) {
      const body = init.body && JSON.parse(init.body)
      asked.push({ url, method: init.method, auth: init.headers.authorization, body })
      const route = url.slice(`${CANARY.relay}/v1/`.length)
      const said = await (routes[route]?.(body, server)
        ?? (route === 'auth/token' ? issue()
          : route === 'auth/refresh' ? (body.refreshToken === server.refresh ? issue() : { status: 401, body: {} })
          : init.headers.authorization === `Bearer ${server.good}` ? { status: 200, body: { ok: route } } : { status: 401, body: {} }))
      return { status: said.status, json: async () => said.body }
    },
  })
  return { relay, asked, server, kept }
}

test('the app belongs to one channel: the relay, sign-in and app host are the canary web client\'s', () => {
  const wrangler = text('../web/wrangler.toml')
  assert.ok(wrangler.includes(`"${CANARY.relay}"`), 'the relay')
  assert.ok(wrangler.includes(`"${CANARY.workosClient}"`), 'the WorkOS client')
  const config = JSON.parse(text('app.json')).expo
  assert.ok(config.ios.bundleIdentifier.endsWith('.canary'))
  assert.ok(config.ios.associatedDomains.includes(`webcredentials:${CANARY.appHost}`))
  assert.equal(`${config.android.scheme}://auth`, CANARY.redirect, 'Android hands the sign-in back by the scheme')
})

test('signing in sends only the verifier\'s hash to the sign-in page, and the verifier with the code to the relay', async () => {
  let opened
  const { relay, asked, kept } = setup({ browse: async (url, redirect) => { opened = new URL(url); return `${redirect}?code=c%2F1&state=${opened.searchParams.get('state')}` } })
  assert.equal(relay.account, null)
  let told = 0
  relay.onAccount(() => told++)
  assert.deepEqual(await relay.signIn(), { id: 'u1', email: 'o@example.com' })
  assert.equal(told, 1)
  const query = Object.fromEntries(opened.searchParams)
  assert.equal(opened.origin + opened.pathname, 'https://api.workos.com/user_management/authorize')
  assert.equal(query.redirect_uri, 'farcooler-canary://auth')
  assert.equal(query.code_challenge_method, 'S256')
  const { code, verifier } = asked[0].body
  assert.equal(code, 'c/1')
  assert.ok(verifier.length >= 43)
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), query.code_challenge)
  assert.ok(!opened.href.includes(verifier))
  // Kept for the next launch.
  assert.deepEqual(setup({ kept }).relay.account, { id: 'u1', email: 'o@example.com' })
})

test('an answer nobody here asked for signs nobody in', async () => {
  const cases = [
    [async () => null, /declined/],
    [async (_, redirect) => `${redirect}?code=c&state=other`, /failed/],
    [async (_, redirect) => `${redirect}?error=access_denied`, /failed/],
    [async url => `https://evil.example/?code=c&state=${new URL(url).searchParams.get('state')}`, /failed/],
    [async url => `farcooler-canary://auth.evil?code=c&state=${new URL(url).searchParams.get('state')}`, /failed/],
  ]
  for (const [browse, why] of cases) {
    const { relay, asked } = setup({ browse })
    await assert.rejects(relay.signIn(), why)
    assert.deepEqual([asked.length, relay.account], [0, null])
  }
  await assert.rejects(setup({ routes: { 'auth/token': () => ({ status: 502, body: {} }) } }).relay.signIn(), /unreachable/)
  await assert.rejects(setup({ routes: { 'auth/token': () => ({ status: 401, body: {} }) } }).relay.signIn(), /failed/)
})

test('a call carries the token to the relay alone, and an ended token is refreshed once for every call waiting', async () => {
  const { relay, asked, server } = setup()
  assert.deepEqual(await relay.call('directory/me', {}), { status: 401, body: null })
  assert.equal(asked.length, 0, 'signed out, nothing is sent')
  await relay.signIn()
  assert.equal((await relay.call('web/pins')).status, 200)
  assert.equal(asked.at(-1).method, 'GET')
  server.good = 'moved'
  asked.length = 0
  const answers = await Promise.all([relay.call('directory/me', {}), relay.call('rtc/open', { runner: 'r' }), relay.call('rtc/poll', {})])
  assert.deepEqual(answers.map(a => a.status), [200, 200, 200])
  assert.equal(asked.filter(a => a.url.endsWith('auth/refresh')).length, 1)
  assert.ok(asked.every(a => a.url.startsWith(`${CANARY.relay}/v1/`)))
  assert.deepEqual(await relay.call('../x', {}), { status: 404, body: null })
})

test('only the relay\'s own refusal ends the sign-in; a relay that can\'t be reached doesn\'t', async () => {
  let refusal = { status: 502, body: {} }
  const { relay, server } = setup({ routes: { 'auth/refresh': () => refusal } })
  await relay.signIn()
  server.good = 'moved'
  assert.equal((await relay.call('directory/me', {})).status, 0)
  assert.ok(relay.account)
  refusal = { status: 401, body: {} }
  assert.equal((await relay.call('directory/me', {})).status, 401)
  assert.equal(relay.account, null)
})

test('signing out forgets the tokens first, ends the session, and a refresh under way brings nothing back', async () => {
  let release
  const held = new Promise(done => { release = done })
  const { relay, asked, server, kept } = setup({ routes: { 'auth/refresh': async () => { await held; return { status: 200, body: { accessToken: 'late', refreshToken: 'late', userId: 'u1' } } }, 'auth/logout': () => ({ status: 200, body: {} }) } })
  await relay.signIn()
  const refresh = server.refresh
  server.good = 'moved'
  const waiting = relay.call('directory/me', {})
  await until('the refresh under way', () => asked.some(a => a.url.endsWith('auth/refresh')))
  assert.equal(await relay.signOut(), true)
  assert.deepEqual(asked.at(-1).body, { refreshToken: refresh })
  release()
  assert.equal((await waiting).status, 401)
  assert.equal(relay.account, null)
  assert.equal(kept.store.get('fc.account'), undefined)
})

test('signing out hands the relay this phone\'s push token with the session, and only then (ov-2075)', async () => {
  const { relay, asked, server } = setup({ routes: { 'auth/logout': () => ({ status: 200, body: {} }) } })
  await relay.signIn()
  const refreshToken = server.refresh
  assert.ok(await relay.signOut('ab'.repeat(32)))
  const installSecret = relay.installSecret()
  assert.deepEqual(asked.at(-1).body, { refreshToken, pushToken: 'ab'.repeat(32), installSecret })
  const sent = asked.length
  await relay.signOut('ab'.repeat(32))
  assert.equal(asked.length, sent, 'nobody is signed in to say it')
})

test('the install\'s secret is made once and outlives every sign-out (ov-2150)', async () => {
  const { relay, kept } = setup({ routes: { 'auth/logout': () => ({ status: 200, body: {} }) } })
  await relay.signIn()
  const made = relay.installSecret()
  assert.match(made, /^[A-Za-z0-9_-]{43}$/, 'the shape the relay takes')
  await relay.signOut('ab'.repeat(32))
  assert.equal(relay.installSecret(), made)
  assert.equal(setup({ kept }).relay.installSecret(), made, 'after the app is closed too')
  assert.notEqual(setup().relay.installSecret(), made)
})

test('each word has a sentence, and an unknown one is said as it is', () => {
  assert.match(saysWhy('passkey_needed'), /passkey/)
  assert.match(saysWhy('no_secure_key'), /no secure hardware.*passkey/)
  assert.equal(saysWhy('constructor'), 'constructor')
  // Each way the passkey can find no runners names the page that saves them.
  for (const word of ['not_found', 'unverified', 'no_provider']) assert.ok(saysWhy(word).includes(`${CANARY.appHost}/app in this phone`), word)
})

test('a dropped connection is said in a plain sentence, and no screen shows an unknown word (ov-2075)', () => {
  const scheme = 'farcooler-spike'
  const status = (state, why) => saysStatus({ state, why, retryMs: 1000 }, scheme)
  assert.equal(status('lost', 'lost'), 'The connection to the runner was lost. Trying again in 1\u00a0s.')
  for (const word of ['some_new_word', 'constructor', 'the core didn\'t answer linkDial in 5 ms', '']) {
    assert.equal(status('lost', word), 'The connection to the runner failed. Trying again in 1\u00a0s.')
    assert.equal(status('stopped', word), 'The connection to the runner failed.')
    assert.equal(status('refused', word), 'That address didn’t work. Run farcooler web again and open the new one.')
    assert.equal(saysFailure(word), 'That didn’t work. Try again.')
  }
  // Workspaces that share a name are told apart (ov-2113); one from a core that has no label goes by its name.
  assert.equal(saysStatus({ state: 'live', workspaces: [{ id: 'a', name: 'Main', label: 'Main · farcooler' }, { id: 'b', name: 'Main', label: 'Main · side-project' }, { id: 'c', name: 'Billing' }] }, scheme),
    'Connected. Workspaces: Main · farcooler, Main · side-project, Billing.')
  assert.equal(status('stopped', 'passkey_needed'), saysWhy('passkey_needed'))
  assert.equal(saysFailure('declined'), 'You closed the prompt.')
})
