// The path the browser walks dial (ov-1536): a stub relay that signals as
// services/relay/src/signal.ts does, a runner end on a real WebRTC data
// channel in front of a real sshd, and a local TURN server.
//
// - **The relay** takes the page's `/api/relay/rtc/{open,send,poll}` and holds
//   the runner's WebSocket at `/v1/rtc/runner`, with a Bearer token, as the
//   relay does. It also answers the two directory routes the page needs to find
//   a runner (src/client/runner-dial.ts).
// - **The runner end** here is a stand-in: a client of that WebSocket whose
//   peer connection is a headless Chromium's, splicing the `ssh` channel to the
//   scratch sshd. A runner that dials the same WebSocket with a token from
//   `runner().token` takes its place; nothing else in a walk knows which it is.
// - **The splice** is in Node, so a walk can delay it, make it go silent (a
//   path that died without closing) or destroy it (a dropped connection).

import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

import { chromium } from 'playwright-core'
import { WebSocket, WebSocketServer } from 'ws'

import { trace } from './dial-trace.mjs'
import { channelKeeper, channelWorker } from './stand-in-voice.mjs'

const ACCOUNT = 'acct-test'
const TEAM = { id: 'team-personal', personal: true, role: 'admin' }
const hex = () => randomBytes(16).toString('hex')
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

/// An OpenSSH key line's `SHA256:` fingerprint, as `ssh-keygen -lf` prints it.
const fingerprintOf = line => `SHA256:${createHash('sha256').update(Buffer.from(line.trim().split(/\s+/)[1], 'base64')).digest('base64').replace(/=+$/, '')}`

/// The local TURN server (crates/turnsrv): UDP, TCP and, with a certificate,
/// TLS, all on loopback with one credential. It stops when its stdin closes.
export async function startTurn(binary, { cert, key } = {}) {
  const args = ['-udp', '127.0.0.1:0', '-tcp', '127.0.0.1:0', ...(cert ? ['-tls', '127.0.0.1:0', '-cert', cert, '-key', key] : [])]
  const child = spawn(binary, args, { stdio: ['pipe', 'pipe', 'ignore'] })
  const at = {}
  const lines = createInterface({ input: child.stdout })
  await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', code => reject(new Error(`the TURN server exited with ${code}`)))
    lines.on('line', line => {
      if (line === 'ready') return resolve()
      const [kind, address] = line.split(' ')
      at[kind] = address
    })
  })
  return {
    urls: {
      udp: `turn:${at.udp}?transport=udp`,
      tcp: `turn:${at.tcp}?transport=tcp`,
      ...(at.tls ? { tls: `turns:${at.tls}?transport=tcp` } : {}),
    },
    /// The relay is gone, as when a network takes the path away.
    async stop() {
      if (child.exitCode !== null || child.signalCode) return
      const gone = once(child, 'exit')
      child.kill('SIGKILL')
      await gone
    },
  }
}

/// ICE servers as the relay hands them out. With no URL given there is nothing
/// to ask, so the list names a STUN port nobody listens on: what a STUN-only
/// relay that can't be reached looks like.
/// A walk may also hand over servers with their own credential, as
/// `{urls, username, credential}` (real Cloudflare's, read from a file).
export const iceFor = urls =>
  !Array.isArray(urls) ? { ...urls, ttl: 3600 } : urls.length ? { urls, username: 'rtc', credential: 'rtc', ttl: 3600 } : { urls: ['stun:127.0.0.1:9'], ttl: 3600, stun_only: 'no_key' }

/// The stand-in runner's page: one peer connection per session. Runs in the
/// browser, so it takes only what it is passed.
///
/// An offer that names `restart` is an ICE restart of that session's
/// connection (ov-1653), as crates/rtc's door takes one: the same peer
/// connection answers it, with the new session's servers, and signals on the
/// new session from then on. `restarts` false refuses it `no_session`, as a
/// runner that no longer holds the connection does.
///
/// A connection whose ICE fails is held for `graceMs` before it ends
/// `failed`, as the door holds one (crates/rtc `GRACE`), so a page that slept
/// past ICE's 30 s can still move it. 0 ends it at once.
///
/// A channel whose protocol asks for it has its connection to sshd kept for
/// `keepMs` after it closes, and handed to the next that names it (ov-1898),
/// as crates/rtc's `keep.rs` does. `keepMs` 0 is a runner older than that.
function standInPage() {
  const did = (id, what) => void globalThis.standInDid(`${id.slice(0, 6)} ${what}`)
  const sessions = new Map()
  /// Kept connections to sshd, by their token in hex.
  const kept = new Map()
  const hexOf = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
  const frame = (kind, ...parts) => {
    const all = [Uint8Array.of(kind), ...parts]
    const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
    all.reduce((at, p) => (out.set(p, at), at + p.length), 0)
    return out
  }
  const count = n => {
    const out = new Uint8Array(8)
    new DataView(out.buffer).setBigUint64(0, BigInt(n))
    return out
  }
  const countOf = bytes => Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0))
  function keepStream(splice, keepMs) {
    const token = crypto.getRandomValues(new Uint8Array(32))
    const sshd = new WebSocket(splice)
    sshd.binaryType = 'arraybuffer'
    const stream = { token, channel: null, out: [], from: 0, arrived: 0, told: 0, waiting: [], expiry: null }
    const say = bytes => stream.channel?.send(bytes)
    const end = () => {
      clearTimeout(stream.expiry)
      kept.delete(hexOf(token))
      say(frame(2))
      stream.channel?.close()
      sshd.close()
    }
    sshd.onopen = () => stream.waiting.splice(0).forEach(bytes => sshd.send(bytes))
    sshd.onclose = end
    sshd.onmessage = e => {
      for (let at = 0; at < e.data.byteLength; at += 16383) {
        const part = new Uint8Array(e.data.slice(at, at + 16383))
        stream.out.push(part)
        say(frame(0, part))
      }
    }
    const acked = to => {
      while (stream.out.length && stream.from + stream.out[0].length <= to) stream.from += stream.out.shift().length
      if (to > stream.from) {
        stream.out[0] = stream.out[0].slice(to - stream.from)
        stream.from = to
      }
    }
    stream.carry = (channel, has) => {
      clearTimeout(stream.expiry)
      const old = stream.channel
      stream.channel = channel
      old?.close()
      if (has === undefined) say(frame(0x10, token))
      else {
        acked(has)
        say(frame(0x12, count(stream.arrived)))
        stream.out.forEach(part => say(frame(0, part)))
      }
      channel.onmessage = e => {
        const bytes = new Uint8Array(e.data)
        if (bytes[0] === 1) return acked(countOf(bytes.subarray(1)))
        if (bytes[0] !== 0) return end()
        stream.arrived += bytes.length - 1
        if (sshd.readyState === 1) sshd.send(bytes.slice(1))
        else stream.waiting.push(bytes.slice(1))
        if (stream.arrived - stream.told >= 32768) {
          stream.told = stream.arrived
          say(frame(1, count(stream.arrived)))
        }
      }
      return () => {
        if (stream.channel !== channel) return
        stream.channel = null
        globalThis.standInSaw('kept')
        stream.expiry = setTimeout(end, keepMs)
      }
    }
    kept.set(hexOf(token), stream)
    return stream
  }
  globalThis.fromRelay = async (runner, splice, message, policy, restarts, graceMs, keepMs) => {
    const id = message.session
    did(id, `hears ${message.type}`)
    let s = sessions.get(id)
    if (!s) sessions.set(id, (s = { runner, early: [], signal: id }))
    const send = m => globalThis.toRelay(runner, { session: s.signal, ...m })
    if (message.type === 'ice_servers') {
      const { urls, username, credential } = message
      s.ice = [{ urls, ...(username ? { username, credential } : {}) }]
    } else if (message.type === 'offer' && message.restart) {
      const live = sessions.get(message.restart)
      if (!restarts || !live?.pc || live.pc.connectionState === 'closed') {
        return globalThis.toRelay(runner, { session: id, type: 'end', reason: 'no_session' })
      }
      if (s.ice) live.pc.setConfiguration({ iceServers: s.ice, iceTransportPolicy: policy })
      // The new session's messages are the live one's from now on.
      sessions.set(id, live)
      live.signal = id
      await live.pc.setRemoteDescription({ type: 'offer', sdp: message.sdp })
      await live.pc.setLocalDescription(await live.pc.createAnswer())
      globalThis.toRelay(runner, { session: id, type: 'answer', sdp: live.pc.localDescription.sdp })
    } else if (message.type === 'offer') {
      const pc = (s.pc = new RTCPeerConnection({ iceServers: s.ice ?? [], iceTransportPolicy: policy }))
      // The answer goes first: the page has nowhere to put a candidate before it.
      let release
      const answered = new Promise(done => (release = done))
      pc.onicecandidate = e =>
        void answered.then(() => send({ type: 'candidate', candidate: e.candidate?.candidate ?? '', sdpMid: e.candidate?.sdpMid ?? null, sdpMLineIndex: e.candidate?.sdpMLineIndex ?? null }))
      let held = null
      let failing = null
      const failed = () => {
        if (held || pc.connectionState === 'closed') return
        const end = () => {
          send({ type: 'end', reason: 'failed' })
          pc.close()
        }
        if (!graceMs || !s.spliced) return end()
        globalThis.standInSaw('held')
        held = setTimeout(end, graceMs)
      }
      pc.onconnectionstatechange = () => {
        const state = pc.connectionState
        globalThis.standInSaw(`state ${state}`)
        did(id, state)
        if (state === 'connected') {
          clearTimeout(failing)
          failing = null
          if (held) {
            clearTimeout(held)
            held = null
            globalThis.standInSaw('unheld')
          }
        }
        // Chromium may sit in `disconnected` for good when its relay goes;
        // webrtc-rs, the runner's, fails 25 s after it disconnects.
        if (state === 'disconnected') failing ??= setTimeout(failed, 25_000)
        if (state === 'failed') failed()
      }
      pc.ondatachannel = ({ channel: offered }) => {
        const { label, protocol } = offered
        did(id, `channel offered, ${protocol || 'bare'}`)
        if (label !== 'ssh') return offered.close()
        s.spliced = true
        const channel = globalThis.takeChannel(offered, what => did(id, what))
        if (keepMs && protocol === 'fc-keep.1') {
          // The HELLO is the runner's first word.
          const gone = keepStream(splice, keepMs).carry(channel)
          channel.onclose = () => (gone(), pc.close())
          return
        }
        if (keepMs && protocol === 'fc-resume.1') {
          channel.onclose = () => pc.close()
          channel.onmessage = e => {
            const bytes = new Uint8Array(e.data)
            const stream = kept.get(hexOf(bytes.subarray(1, 33)))
            did(id, stream ? 'takes a kept stream up' : 'holds no such stream')
            if (!stream) return channel.send(frame(0x13))
            globalThis.standInSaw('resumed')
            const gone = stream.carry(channel, countOf(bytes.subarray(33)))
            channel.onclose = () => (gone(), pc.close())
          }
          return
        }
        const sshd = new WebSocket(splice)
        sshd.binaryType = 'arraybuffer'
        const waiting = []
        channel.onmessage = e => (sshd.readyState === 1 ? sshd.send(e.data) : waiting.push(e.data))
        sshd.onopen = () => waiting.splice(0).forEach(bytes => sshd.send(bytes))
        sshd.onmessage = e => {
          for (let at = 0; at < e.data.byteLength; at += 16384) channel.send(e.data.slice(at, at + 16384))
        }
        sshd.onclose = () => channel.close()
        channel.onclose = () => {
          sshd.close()
          pc.close()
        }
      }
      await pc.setRemoteDescription({ type: 'offer', sdp: message.sdp })
      await pc.setLocalDescription(await pc.createAnswer())
      send({ type: 'answer', sdp: pc.localDescription.sdp })
      release()
      for (const candidate of s.early.splice(0)) await pc.addIceCandidate(candidate).catch(() => {})
    } else if (message.type === 'candidate' && message.candidate) {
      const candidate = { candidate: message.candidate, sdpMid: message.sdpMid, sdpMLineIndex: message.sdpMLineIndex }
      if (s.pc?.remoteDescription) await s.pc.addIceCandidate(candidate).catch(() => {})
      else s.early.push(candidate)
    } else if (message.type === 'end') {
      s.pc?.close()
      sessions.delete(id)
    }
  }
}

/// The stub relay, and the stand-in runners behind it. `delay` holds each
/// splice message this many ms each way; `ice` says which ICE servers each
/// side is handed, asked per session; `standInPolicy` `'relay'` keeps the
/// stand-in to relayed candidates, so no direct pair exists. `standInGraceMs`
/// is how long the stand-in holds a connection whose ICE failed, and
/// `standInKeepMs` one to sshd whose channel closed (ov-1898; 0 is a runner
/// that keeps none).
export async function startRtc({ delay = 0, ice = { browser: () => [], runner: () => [] }, standInPolicy = () => 'all', standInRestarts = () => true, standInGraceMs = () => 0, standInKeepMs = () => 60_000 } = {}) {
  const later = send => (delay > 0 ? setTimeout(send, delay) : send())
  const trusted = new Map()
  const runners = new Map()
  const sessions = new Map()
  /// Every signaling call and offer, for a walk to count; `restarts` are the
  /// offers that name an earlier session (ov-1653).
  /// `held` and `unheld` count the stand-in's connections whose ICE failed,
  /// and those a restart brought back; `state <name>` each connection state
  /// it saw; `kept` and `resumed` connections to sshd left without a channel,
  /// and taken up by another (ov-1898).
  const seen = { opens: 0, offers: 0, restarts: 0, held: 0, unheld: 0 }

  const server = createServer((_, response) => response.writeHead(404).end())
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    const byToken = url.pathname === '/v1/rtc/runner' && [...runners.values()].find(r => request.headers.authorization === `Bearer ${r.token}`)
    const bySplice = url.pathname.startsWith('/splice/') && runners.get(url.pathname.slice('/splice/'.length))
    if (!byToken && !bySplice) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n')
    sockets.handleUpgrade(request, socket, head, ws => (byToken ? attach(byToken, ws) : splice(bySplice, ws)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `http://127.0.0.1:${server.address().port}`

  /// The runner's signaling socket. A second one replaces the first.
  function attach(runner, ws) {
    runner.socket?.close(4000, 'replaced')
    runner.socket = ws
    for (const waiting of runner.online.splice(0)) waiting()
    ws.on('message', data => {
      if (String(data) === 'ping') return ws.send('pong')
      const message = JSON.parse(String(data))
      const session = sessions.get(message.session)
      if (!session || session.runner !== runner || session.ended) return
      session.queue.push({ seq: ++session.seq, message })
      trace('relay', `${session.id.slice(0, 6)} queues the runner's ${message.type} ${message.reason ?? ''}`)
      if (message.type === 'end') session.ended = true
      session.wake()
    })
    ws.on('close', () => runner.socket === ws && (runner.socket = null))
  }

  function splice(runner, ws) {
    const tcp = createConnection({ host: '127.0.0.1', port: runner.port })
    const path = { dead: false }
    let at = ''
    let heard = false
    tcp.on('connect', () => trace('splice', `${(at = `:${tcp.localPort}`)} connected to sshd`))
    tcp.on('data', () => heard || ((heard = true), trace('splice', `${at} sshd spoke first`)))
    runner.paths.add(path)
    runner.sockets.add(tcp)
    tcp.on('data', data => later(() => !path.dead && ws.readyState === WebSocket.OPEN && ws.send(data)))
    tcp.on('close', () => {
      trace('splice', `${at} closed`)
      runner.sockets.delete(tcp)
      runner.paths.delete(path)
      later(() => !path.dead && ws.close())
    })
    tcp.on('error', e => {
      trace('splice', `${at} ${e.message}`)
      ws.close()
    })
    ws.on('message', data => later(() => !path.dead && tcp.write(data)))
    ws.on('close', () => tcp.destroy())
  }

  // The stand-in's browser, started with the first runner that needs one. It
  // names its real addresses, as a runner does, and may use loopback.
  let standIn = null
  async function peerPage() {
    standIn ??= (async () => {
      const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'] })
      const page = await browser.newPage()
      await page.exposeFunction('toRelay', (name, message) => {
        const ws = runners.get(name)?.client
        if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message))
      })
      await page.exposeFunction('standInSaw', what => void (seen[what] = (seen[what] ?? 0) + 1))
      await page.exposeFunction('standInDid', what => trace('runner', what))
      await page.evaluate(`{
        const source = ${JSON.stringify(`(${channelWorker})(self)`)}
        globalThis.takeChannel = (${channelKeeper})(new Worker(URL.createObjectURL(new Blob([source]))))
      }`)
      await page.evaluate(standInPage)
      return { browser, page }
    })()
    return (await standIn).page
  }

  /// One poll's wait: until the session has something, or `ms` pass.
  const waitOn = (session, ms) =>
    new Promise(resolve => {
      const done = () => {
        clearTimeout(timer)
        session.waiters.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      session.waiters.add(done)
    })

  async function signal(route, body) {
    const runner = [...runners.values()].find(r => r.id === body.runner)
    if (route === 'poll') {
      const session = sessions.get(body.session)
      if (!session) return json({ error: 'not found' }, 404)
      session.queue = session.queue.filter(q => q.seq > body.after)
      if (!session.queue.length && !session.ended && body.wait > 0) await waitOn(session, Math.min(body.wait, 25) * 1000)
      return json({ messages: session.queue.map(q => q.message), cursor: session.queue.at(-1)?.seq ?? body.after, ended: session.ended })
    }
    // One 404 for every refusal, as the relay gives.
    const device = trusted.get(body.device)
    if (!runner || !device) return json({ error: 'not found' }, 404)
    if (runner.socket?.readyState !== WebSocket.OPEN) return json({ error: 'runner_offline' }, 503)
    if (route === 'open') {
      seen.opens++
      const session = { id: hex(), runner, device, queue: [], seq: 0, ended: false, waiters: new Set(), wake: () => [...session.waiters].forEach(w => w()) }
      sessions.set(session.id, session)
      trace('relay', `${session.id.slice(0, 6)} opened`)
      runner.socket.send(JSON.stringify({ session: session.id, type: 'ice_servers', ...iceFor(ice.runner()) }))
      return json({ session: session.id, ice_servers: { session: session.id, type: 'ice_servers', ...iceFor(ice.browser()) } })
    }
    const message = body.message
    const session = sessions.get(message?.session)
    if (!session || session.runner !== runner) return json({ error: 'not found' }, 404)
    if (session.ended) return json({ error: 'ended' }, 410)
    trace('relay', `${session.id.slice(0, 6)} passes on the page's ${message.type} ${message.reason ?? ''}`)
    if (message.type === 'offer') seen.offers++
    if (message.type === 'offer' && message.restart) seen.restarts++
    runner.socket.send(JSON.stringify(message.type === 'offer' ? { ...message, device: { id: device.id, account: ACCOUNT, fingerprints: [device.fingerprint] } } : message))
    if (message.type === 'end') {
      sessions.delete(session.id)
      session.wake()
    }
    return json({ ok: true })
  }

  return {
    url,
    seen,
    /// The page's passkey, as `directory/me` lists this browser's device.
    trust(keyLine) {
      const fingerprint = fingerprintOf(keyLine)
      if (![...trusted.values()].some(d => d.fingerprint === fingerprint)) {
        const id = `device-${trusted.size + 1}`
        trusted.set(id, { id, fingerprint })
      }
    },
    /// A directory runner called `name`, with sshd on `port`. `standIn: false`
    /// leaves its socket for a real runner to dial with `token`.
    async runner(name, port, { standIn: stand = true } = {}) {
      const runner = { name, id: `dir-${name}`, token: hex(), port, socket: null, client: null, online: [], sockets: new Set(), paths: new Set() }
      /// Every path open now goes silent; ones opened after are fine.
      runner.blackhole = () => runner.paths.forEach(path => (path.dead = true))
      runners.set(name, runner)
      if (!stand) return runner
      const page = await peerPage()
      const client = (runner.client = new WebSocket(`${url.replace('http', 'ws')}/v1/rtc/runner`, { headers: { authorization: `Bearer ${runner.token}` } }))
      client.on('message', data => {
        void page.evaluate(([name, splice, message, policy, restarts, graceMs, keepMs]) => globalThis.fromRelay(name, splice, message, policy, restarts, graceMs, keepMs), [name, `${url.replace('http', 'ws')}/splice/${name}`, JSON.parse(String(data)), standInPolicy(), standInRestarts(), standInGraceMs(), standInKeepMs()]).catch(e => trace('runner', `threw: ${e.message.split('\n')[0]}`))
      })
      await new Promise((resolve, reject) => {
        client.once('error', reject)
        runner.online.push(resolve)
      })
      return runner
    },
    /// Take `name` off the relay, as a runner that stopped.
    offline(name) {
      const runner = runners.get(name)
      runner?.client?.close()
      runner?.socket?.close()
      if (runner) runner.socket = null
    },
    /// The page's `/api/relay` calls: signaling answered here, the directory
    /// filled in over what `next` (the walk's other stubs) answers.
    async fetch(request, next) {
      const path = new URL(request.url).pathname
      if (path.startsWith('/api/relay/rtc/')) return await signal(path.slice('/api/relay/rtc/'.length), await request.json())
      if (path === '/api/relay/directory/devices/register') {
        const sent = await request.clone().json().catch(() => null)
        const answer = await next(request)
        if (answer.ok && sent?.keyA) this.trust(sent.keyA)
        return answer
      }
      if (path !== '/api/relay/directory/me' && path !== '/api/relay/directory/teams/runners') return await next(request)
      const answer = await next(request)
      const body = answer.ok ? await answer.json() : answer.status === 404 ? {} : null
      if (!body) return answer
      const headers = new Headers(answer.headers)
      headers.delete('content-length')
      headers.set('content-type', 'application/json')
      if (path.endsWith('/me')) {
        body.teams ??= [TEAM]
        body.devices = [...(body.devices ?? []), ...[...trusted.values()].map(d => ({ id: d.id, keyAFingerprint: d.fingerprint, state: 'trusted' }))]
      } else if (!body.complete) {
        const listed = body.runners ?? []
        body.runners = [...listed, ...[...runners.values()].filter(r => !listed.some(l => l.id === r.id)).map(r => ({ id: r.id, name: r.name, lastSeenAt: Date.now(), access: [{ user: ACCOUNT }] }))]
      }
      return new Response(JSON.stringify(body), { status: 200, headers })
    },
    async close() {
      for (const runner of runners.values()) {
        runner.client?.terminate()
        for (const socket of runner.sockets) socket.destroy()
      }
      sockets.clients.forEach(ws => ws.terminate())
      server.closeAllConnections()
      server.close()
      if (standIn) await (await standIn).browser.close()
    },
  }
}
