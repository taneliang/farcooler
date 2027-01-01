// The Android build's number, from what Play has (ov-2266), and the certificate Play signs with (ov-2317): scripts/play.mjs, against a stand-in for Google.
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { test } from 'node:test'

import { certificates, fingerprint, highest, next, token } from '../scripts/play.mjs'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
const answer = (body, status = 200) => ({ ok: status < 300, status, json: async () => body })

test('the number is the commit count, or one above what Play has', () => {
  assert.equal(next(8242, 0), 8242)
  assert.equal(next(8242, 6326), 8242)
  assert.equal(next(8242, 8242), 8243)
  assert.equal(next(8242, 9000), 9001)
  assert.throws(() => next(NaN, 1), /commit count/)
  assert.throws(() => next(1, 2_100_000_000), /Play takes/)
})

test('the token is asked for with a claim the account signed', async () => {
  let sent
  const access = await token(JSON.stringify({ client_email: 'ci@example.com', private_key: privateKey }), async (url, { body }) => {
    sent = [url, body.get('assertion')]
    return answer({ access_token: 'T' })
  }, 1_000_000)
  assert.equal(access, 'T')
  const [header, claims, signature] = sent[1].split('.')
  assert.equal(sent[0], 'https://oauth2.googleapis.com/token')
  assert.ok(verify('RSA-SHA256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url')))
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), { iss: 'ci@example.com', scope: 'https://www.googleapis.com/auth/androidpublisher', aud: sent[0], iat: 1000, exp: 1600 })
})

test('a key that is not JSON is not quoted back', async () => {
  await assert.rejects(token('SECRETKEY', null), e => !e.message.includes('SECRET') && /is not JSON/.test(e.message))
})

test('the highest is taken over bundles, APKs and tracks, and the edit is thrown away', async () => {
  const asked = []
  const play = async (url, { method }) => {
    const path = url.split('/edits')[1]
    asked.push(`${method} ${path}`)
    if (method === 'POST') return answer({ id: 'e' })
    if (path === '/e/bundles') return answer({ bundles: [{ versionCode: 12 }] })
    if (path === '/e/apks') return answer({})
    if (path === '/e/tracks') return answer({ tracks: [{ releases: [{ versionCodes: ['40'] }, {}] }, {}] })
    return { ok: true, status: 204 }
  }
  assert.equal(await highest('com.example', 'T', play), 40)
  assert.deepEqual(asked, ['POST ', 'GET /e/bundles', 'GET /e/apks', 'GET /e/tracks', 'DELETE /e'])
})

test('a package Play does not know stops the run, saying so', async () => {
  await assert.rejects(highest('com.example', 'T', async () => answer({ error: { message: 'Package not found: com.example.' } }, 404)), /404 Package not found/)
})

const PRINT = Array.from({ length: 32 }, (_, i) => (i + 200).toString(16).toUpperCase()).join(':')

test("a certificate's hash is read however Play writes it, and nothing else is", () => {
  const bytes = Buffer.from(PRINT.replaceAll(':', ''), 'hex')
  for (const said of [PRINT, PRINT.toLowerCase(), bytes.toString('hex'), bytes.toString('base64'), bytes.toString('base64url')]) assert.equal(fingerprint(said), PRINT, said)
  for (const said of [undefined, '', PRINT.slice(3), `${PRINT}:00`, bytes.subarray(1).toString('base64')]) assert.throws(() => fingerprint(said), /not a SHA-256/)
})

test("the certificates are those of the newest bundle's APKs, each once", async () => {
  const asked = []
  const play = (bundles, generatedApks) => async (url, { method }) => {
    const path = url.split('/com.example/')[1]
    asked.push(`${method} ${path}`)
    if (method === 'POST') return answer({ id: 'e' })
    return answer(path === 'edits/e/bundles' ? { bundles } : { generatedApks })
  }
  const of = certificateSha256Hash => ({ certificateSha256Hash })
  assert.deepEqual(await certificates('com.example', 'T', play([{ versionCode: 12 }, { versionCode: 40 }, { versionCode: 9 }], [of(PRINT), of(PRINT.toLowerCase())])), { code: 40, prints: [PRINT] })
  assert.deepEqual(asked, ['POST edits', 'GET edits/e/bundles', 'DELETE edits/e', 'GET generatedApks/40'])
  await assert.rejects(certificates('com.example', 'T', play([], [])), /no bundle/)
  await assert.rejects(certificates('com.example', 'T', play([{ versionCode: 1 }], [])), /no APKs/)
})
