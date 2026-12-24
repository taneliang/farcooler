import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
const W = process.argv[2]
const db = new DatabaseSync(':memory:')
for (const f of readdirSync(W + '/services/relay/migrations').sort()) db.exec(readFileSync(`${W}/services/relay/migrations/${f}`, 'utf8'))
const stmt = (sql, args = []) => ({ bind: (...a) => stmt(sql, a), _run() { const s = db.prepare(sql); const r = s.columns().length ? { results: s.all(...conv(sql, args)), meta: { changes: 0 } } : { results: [], meta: { changes: Number(s.run(...conv(sql, args)).changes) } }; return r },
  async run() { return this._run() }, async all() { return this._run() }, async first() { return this._run().results[0] ?? null } })
const conv = (_s, a) => a.map(v => v === undefined ? null : typeof v === 'boolean' ? Number(v) : v)
const DB = { prepare: s => stmt(s), async batch(l) { return l.map(x => x._run()) } }
const b64 = v => Buffer.from(v).toString('base64url')
const rsa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const jwk = { ...(await crypto.subtle.exportKey('jwk', rsa.publicKey)), kid: 't' }
const ec = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const p8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', ec.privateKey)).toString('base64')
const env = { DB, CHANNEL: 'canary', WORKOS_ISSUER: 'https://issuer.test', WORKOS_CLIENT_ID: 'client_t', WORKOS_API_KEY: 'x', APNS_KEY_P8: `-----BEGIN PRIVATE KEY-----\n${p8}\n-----END PRIVATE KEY-----`, APNS_KEY_ID: 'K', APNS_TEAM_ID: 'T', APNS_TOPIC: 'com.farcooler.ios.canary' }
let pushes = []
globalThis.fetch = async (u, i) => { u = String(u.url ?? u); if (u.includes('jwks')) return Response.json({ keys: [jwk] }); if (u.includes('push.apple.com')) { pushes.push([u.slice(-8), JSON.parse(i.body).aps.alert.title]); return new Response(null, { status: 200 }) } throw new Error('network refused: ' + u) }
const worker = (await import(`${W}/services/relay/src/index.ts`)).default
const session = async sub => { const n = Math.floor(Date.now() / 1000); const t = b64(JSON.stringify({ alg: 'RS256', kid: 't' })) + '.' + b64(JSON.stringify({ sub, iss: env.WORKOS_ISSUER, client_id: env.WORKOS_CLIENT_ID, sid: 's_' + sub, iat: n, exp: n + 3600 })); return t + '.' + b64(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', rsa.privateKey, Buffer.from(t)))) }
const post = async (p, body, bearer) => { const w = []; const r = await worker.fetch(new Request('https://relay.test' + p, { method: 'POST', headers: bearer ? { authorization: 'Bearer ' + bearer } : {}, body: JSON.stringify(body) }), env, { waitUntil: x => w.push(x) }); const out = [r.status, JSON.stringify(await r.json())]; await Promise.all(w); return out }
const rows = () => JSON.stringify(db.prepare('SELECT substr(token,1,8) t, account_id FROM app_push').all())
const PHONE = 'a1'.repeat(32), K = 'SHA256:' + 'A'.repeat(43)
const A = await session('alice'), M = await session('mallory')
const reg = { token: PHONE, environment: 'production', keys: [K] }
console.log('alice registers', await post('/v1/account/apns/add', reg, A), rows())
const daemon = JSON.parse((await post('/v1/daemons', { label: 'box' }, A))[1]).token
const keyAdded = async n => { pushes = []; const r = await post('/v1/notify/key', { kind: 'device', event: 'e' + n }, daemon); console.log('  a device is added to alice’s runner ->', r, 'pushes', JSON.stringify(pushes)) }
await keyAdded(1)
console.log('P1 anonymous /v1/auth/logout with only the push token', await post('/v1/auth/logout', { pushToken: PHONE }), rows())
await keyAdded(2)
console.log('alice registers again', await post('/v1/account/apns/add', reg, A), rows())
console.log('P2 mallory’s session claims the token', await post('/v1/account/apns/add', { ...reg, keys: [] }, M), rows())
await keyAdded(3)
// The app: does it notice?
const { PushRegistration } = await import(`${W}/services/native/src/notices/register.ts`)
let calls = 0; const holder = { account: { id: 'alice' }, noticeKeys: [K] }
const r = new PushRegistration({ permission: async () => 'granted', token: async () => PHONE, simulator: false, profile: async () => null, unregister: async () => {}, call: async () => (calls++, { status: 200, body: {} }) }, () => holder)
await r.tell(); await r.tell(); await r.tell(); console.log('P3 app: tell() at launch and on two returns to the front; calls to the relay =', calls, 'standing =', r.standing)
