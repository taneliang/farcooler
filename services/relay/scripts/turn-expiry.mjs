#!/usr/bin/env node
// What Cloudflare does with an expired TURN credential (ov-1603). For whoever
// holds the TURN key; reports/ov-1603/report.md has the steps.
//
//   node scripts/turn-expiry.mjs --key FILE            mint ttl 60, try it, wait, try again
//   node scripts/turn-expiry.mjs --credentials FILE    try a credential already minted
//        [--ttl 60] [--wait 300] [--hold 240] [--url turns:turn.cloudflare.com:443?transport=tcp]
//
// --key FILE is `{"id": "<TURN_KEY_ID>", "token": "<TURN_KEY_API_TOKEN>"}`;
// --credentials FILE is what generate-ice-servers answered. Either must be
// mode 600. Nothing from them is printed, and nothing is written.
//
// One try is two allocations over one stream each, relaying a datagram a
// second to each other for --hold seconds. Send and Data indications carry no
// credential, so how long data keeps arriving is how long Cloudflare leaves
// the allocation up.
//
// Exit 0: the expired credential was refused an allocation. 1: it was given
// one. 2: no answer either way (including a fresh credential being refused).

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { connect as tcp } from 'node:net'
import { connect as tls } from 'node:tls'

const flag = name => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const ttl = Number(flag('--ttl') ?? 60)
const wait = Number(flag('--wait') ?? 300)
const hold = Number(flag('--hold') ?? 240) // under the 300 s a permission lasts
const url = flag('--url') ?? 'turns:turn.cloudflare.com:443?transport=tcp'

const COOKIE = Buffer.from('2112a442', 'hex')
// Message types: method and class together.
const ALLOCATE = 0x0003
const REFRESH = 0x0004
const PERMIT = 0x0008
const SEND = 0x0016
const DATA = 0x0017
const sleep = ms => new Promise(r => setTimeout(r, ms))

function secret(file) {
  if (statSync(file).mode & 0o077) throw new Error(`${file} must be mode 600`)
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // Not the parser's error: it quotes the file.
    throw new Error(`${file} is not JSON`)
  }
}

function credentialOf(body) {
  const found = [body?.iceServers].flat().find(e => e?.credential)
  if (!found) throw new Error('no TURN credential in the answer')
  return found
}

async function mint({ id, token }) {
  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(id)}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ ttl }),
  }).catch(() => {
    throw new Error('the mint request failed')
  })
  if (!response.ok) throw new Error(`minting was refused (${response.status})`)
  return credentialOf(await response.json())
}

const attr = (type, value) => {
  const out = Buffer.alloc(4 + Math.ceil(value.length / 4) * 4)
  out.writeUInt16BE(type, 0)
  out.writeUInt16BE(value.length, 2)
  value.copy(out, 4)
  return out
}

const header = (type, length, txid) => {
  const out = Buffer.alloc(4)
  out.writeUInt16BE(type, 0)
  out.writeUInt16BE(length, 2)
  return Buffer.concat([out, COOKIE, txid])
}

/// One stream to the TURN server, and the one allocation it may hold.
async function client({ username, credential }) {
  const [, scheme, host, port] = /^(turns?):([^:?]+):(\d+)\?transport=tcp$/.exec(url) ?? []
  if (!scheme) throw new Error('--url must be turn:HOST:PORT?transport=tcp or turns:...')
  const socket = scheme === 'turns' ? tls({ host, port: Number(port), servername: host }) : tcp({ host, port: Number(port) })
  await new Promise((resolve, reject) => {
    socket.once(scheme === 'turns' ? 'secureConnect' : 'connect', resolve)
    socket.once('error', reject)
  })
  const c = { socket, closed: false, onData: () => {}, waiting: new Map(), auth: null }
  socket.on('error', () => {})
  socket.on('close', () => {
    c.closed = true
    for (const done of c.waiting.values()) done(null)
  })
  let buffer = Buffer.alloc(0)
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 20 && buffer.length >= 20 + buffer.readUInt16BE(2)) {
      const message = buffer.subarray(0, 20 + buffer.readUInt16BE(2))
      buffer = buffer.subarray(message.length)
      const attrs = new Map()
      for (let at = 20; at + 4 <= message.length; at += 4 + Math.ceil(message.readUInt16BE(at + 2) / 4) * 4) {
        attrs.set(message.readUInt16BE(at), message.subarray(at + 4, at + 4 + message.readUInt16BE(at + 2)))
      }
      const type = message.readUInt16BE(0)
      if (type === DATA) c.onData(attrs.get(0x0013))
      else c.waiting.get(message.toString('hex', 8, 20))?.({ type, attrs })
    }
  })

  const exchange = (type, attrs) => {
    const txid = randomBytes(12)
    let body = Buffer.concat(attrs)
    if (c.auth) {
      const { realm, nonce } = c.auth
      body = Buffer.concat([body, attr(0x0006, Buffer.from(username)), attr(0x0014, realm), attr(0x0015, nonce)])
      const key = createHash('md5').update(`${username}:${realm}:${credential}`).digest()
      const mac = createHmac('sha1', key).update(Buffer.concat([header(type, body.length + 24, txid), body])).digest()
      body = Buffer.concat([body, attr(0x0008, mac)])
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => done(null), 10_000)
      const done = answer => {
        clearTimeout(timer)
        c.waiting.delete(txid.toString('hex'))
        resolve(answer)
      }
      c.waiting.set(txid.toString('hex'), done)
      socket.write(Buffer.concat([header(type, body.length, txid), body]))
    })
  }

  /// `{ok, code, attrs}`; `code` is the STUN error, or why there is none.
  c.request = async (type, attrs) => {
    for (let tries = 0; ; tries++) {
      const answer = await exchange(type, attrs)
      if (!answer) return { ok: false, code: c.closed ? 'closed' : 'no answer' }
      if (answer.type === (type | 0x0100)) return { ok: true, attrs: answer.attrs }
      const error = answer.attrs.get(0x0009)
      const code = error ? error[2] * 100 + error[3] : 'unreadable'
      // The challenge (401 the first time) and a stale nonce (438).
      const retry = (code === 401 && !c.auth) || code === 438
      if (!retry || tries > 2) return { ok: false, code }
      c.auth = { realm: answer.attrs.get(0x0014), nonce: answer.attrs.get(0x0015) }
    }
  }
  c.send = (peer, data) => socket.write(Buffer.concat([header(SEND, 8 + peer.length + Math.ceil(data.length / 4) * 4, randomBytes(12)), attr(0x0012, peer), attr(0x0013, data)]))
  return c
}

async function attempt(credential, label) {
  const ends = [await client(credential), await client(credential)]
  try {
    const relayed = []
    for (const c of ends) {
      const answer = await c.request(ALLOCATE, [attr(0x0019, Buffer.from([17, 0, 0, 0]))])
      if (!answer.ok) {
        console.log(`${label}: Allocate refused (${answer.code})`)
        return { allocated: false, code: answer.code }
      }
      relayed.push(answer.attrs.get(0x0016))
    }
    console.log(`${label}: Allocate accepted, twice`)
    for (const [i, c] of ends.entries()) {
      const permit = await c.request(PERMIT, [attr(0x0012, relayed[1 - i])])
      if (!permit.ok) console.log(`${label}: CreatePermission refused (${permit.code})`)
    }
    let sent = 0
    let got = 0
    let last = 0
    const started = Date.now()
    ends[1].onData = () => {
      got++
      last = (Date.now() - started) / 1000
    }
    while (Date.now() - started < hold * 1000 && !ends.some(c => c.closed)) {
      ends[0].send(relayed[1], Buffer.from('ping'))
      sent++
      await sleep(1000)
    }
    console.log(`${label}: relayed ${got} of ${sent} datagrams, the last at ${last.toFixed(0)} s; ${ends.some(c => c.closed) ? 'the server closed the connection' : 'the connections stayed open'}`)
    const refresh = await ends[0].request(REFRESH, [])
    console.log(`${label}: Refresh ${refresh.ok ? 'accepted' : `refused (${refresh.code})`}`)
    return { allocated: true }
  } finally {
    for (const c of ends) c.socket.destroy()
  }
}

async function main() {
  let credential
  if (flag('--key')) {
    credential = await mint(secret(flag('--key')))
    // The control, so that a later refusal is the expiry and not a bad key.
    const fresh = await client(credential)
    const answer = await fresh.request(ALLOCATE, [attr(0x0019, Buffer.from([17, 0, 0, 0]))])
    if (answer.ok) await fresh.request(REFRESH, [attr(0x000d, Buffer.alloc(4))])
    fresh.socket.destroy()
    console.log(`fresh, ttl ${ttl}: Allocate ${answer.ok ? 'accepted' : `refused (${answer.code})`}`)
    if (!answer.ok) return 2
    console.log(`waiting ${wait} s`)
    await sleep(wait * 1000)
    return verdict(await attempt(credential, `${wait} s after minting with ttl ${ttl}`))
  }
  const file = flag('--credentials')
  if (!file) throw new Error('--key FILE or --credentials FILE is required')
  credential = credentialOf(secret(file))
  const age = Math.round((Date.now() - statSync(file).mtimeMs) / 1000)
  return verdict(await attempt(credential, `file written ${age} s ago`))
}

// Cloudflare answers a credential that doesn't check out with 400 (seen from
// Chromium too), and RFC 8489 says 401. Anything else (no answer, a quota)
// says nothing about expiry.
const verdict = ({ allocated, code }) => (allocated ? 1 : code === 400 || code === 401 ? 0 : 2)

process.exitCode = await main().catch(e => {
  console.error(`turn-expiry: ${e.message}`)
  return 2
})
