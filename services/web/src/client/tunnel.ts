/// The byte stream SSH runs over: a WebRTC data channel to the runner,
/// signaled through the relay (ov-1536; services/relay/src/signal.ts holds the
/// contract).
///
/// - **The path is ICE's choice.** The browser and the runner try each other's
///   addresses and the relay's STUN and TURN servers at once: direct when
///   something direct answers, through TURN when nothing does, including TURN
///   over TLS on 443 where UDP is blocked.
/// - **Nothing here authenticates anybody.** The relay checks the device
///   before the runner hears of a session, and SSH inside checks the pinned
///   host key and the passkey. A TURN server sees only DTLS records.
/// - **One dial is one signaling session and one peer connection.** There is no
///   ICE restart: a connection that dies (sleep, a new network, an expired
///   TURN credential) ends the stream, and reconnect.ts dials a new one.
///
/// Failures reject with an Error whose message is one of the words copy.ts has
/// a sentence for.

import { afterMicrotasks } from './page-leave'

/// A dialed connection, as crates/web's SSH client takes it.
export interface TunnelConn {
  read(): Promise<Uint8Array | null>
  write(bytes: Uint8Array): void
  close(): void
}

/// Which way a connection's bytes go: straight to the runner, or through a
/// TURN server.
export type Path = 'direct' | 'relay'

export interface RunnerConn extends TunnelConn {
  /// Asked of the connection each time, since ICE may move to a better path.
  /// Null while it can't say.
  path(): Promise<Path | null>
  /// Close, telling the runner why (`closed` when not said): one of
  /// `farcooler_protocol::link_ending`'s words, `page-leave` or `replaced`
  /// (ov-1623). The runner logs any other word as `other`.
  close(why?: string): void
}

export interface DialDeps {
  /// `POST /api/relay/<route>`. `keepalive` asks the browser to send it even
  /// as the page goes away (fetch's `keepalive`).
  call(route: 'rtc/open' | 'rtc/send' | 'rtc/poll', body: Record<string, unknown>, keepalive?: boolean): Promise<{ status: number; body: any }>
  peer(config: RTCConfiguration): RTCPeerConnection
  /// Call `listener` when the page goes away (`pagehide`), with whether it is
  /// kept in the back-forward cache, after every link has had its say
  /// (page-leave.ts's `tunnels`). Answers a function that stops listening.
  leaving?(listener: (persisted: boolean) => void): () => void
}

/// The runner by its directory id, and this browser's own directory device.
export interface Target {
  runner: string
  device: string
}

/// The data channel the runner splices to its sshd. It closes any other.
const LABEL = 'ssh'
/// How long the runner has to answer an offer. It answers at once; this covers
/// two trips through the relay on a slow network.
export const ANSWER_WAIT_MS = 10_000
/// How long ICE has after the answer to open the channel. Long enough for a
/// TURN-over-TLS allocation after every UDP check has been left unanswered.
export const OPEN_WAIT_MS = 20_000
/// How long after the channel opens candidates are still exchanged, so a
/// connection that opened through the relay can move to a direct path.
export const UPGRADE_MS = 5_000
/// The most one data channel message carries: what every browser and
/// webrtc-rs take.
export const CHUNK = 16 * 1024
/// How long each poll asks the relay to wait (its own most is 25 s).
const POLL_WAIT_S = 20
/// The least between two polls that brought nothing, so a relay that answers
/// at once isn't asked in a loop.
const POLL_GAP_MS = 250
/// Failed polls in a row before the dial gives up on the relay.
const POLL_FAILURES = 3

/// The word for a refusal from the relay's `open`, `send` or `poll`.
function refused(status: number): string {
  switch (status) {
    case 404:
      return 'not_enrolled'
    case 503:
      return 'runner_offline'
    case 429:
      return 'busy'
    case 401:
      return 'signed_out'
    default:
      return 'signaling'
  }
}

/// The word for a session ended before it opened: by the runner (crates/rtc's
/// `reason`), or by the relay when the runner's token was revoked
/// (signal.ts's `runner_revoked`), which leaves it no runner to reach. A
/// runner that is stopping (`stopping`, ov-1674) is the same runner, back
/// once it restarts: offline, not a runner to forget.
function endedWord(reason: unknown): string {
  switch (reason) {
    case 'not_enrolled':
    case 'revoked':
      return 'not_enrolled'
    case 'busy':
      return 'busy'
    case 'runner_revoked':
    case 'stopping':
      return 'runner_offline'
    case 'no_sshd':
      return 'no_sshd'
    default:
      return 'no_path'
  }
}

/// The `address port` a candidate line offers as a relay, or null for a line
/// of another type.
function relayAddress(line: string): string | null {
  const field = line.replace(/^a=/, '').trim().split(' ')
  return field[6] === 'typ' && field[7] === 'relay' ? `${field[4]} ${field[5]}` : null
}

/// The path a connection's stats say its bytes take, or null. `relays` are the
/// relayed addresses the runner signaled: a browser that reaches one before its
/// candidate arrives calls it `prflx`, and Firefox goes on calling it that.
export function pathOf(report: RTCStatsReport, relays: ReadonlySet<string> = new Set()): Path | null {
  const rows: any[] = []
  report.forEach((row: any) => rows.push(row))
  const get = (id: unknown): any => (typeof id === 'string' ? (report as unknown as Map<string, any>).get(id) : undefined)
  const selected = rows.find(r => r.type === 'transport' && r.selectedCandidatePairId)?.selectedCandidatePairId
  const pairs = rows.filter(r => r.type === 'candidate-pair')
  // Chromium and WebKit name the pair on the transport; Firefox marks it.
  const pair = get(selected) ?? pairs.find(p => p.selected) ?? pairs.find(p => p.nominated && p.state === 'succeeded')
  const ends = [get(pair?.localCandidateId), get(pair?.remoteCandidateId)]
  if (!ends[0] || !ends[1]) return null
  return ends.some(end => end.candidateType === 'relay' || relays.has(`${end.address} ${end.port}`)) ? 'relay' : 'direct'
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/// Open a data channel to `target`'s sshd.
export async function dial(deps: DialDeps, target: Target): Promise<RunnerConn> {
  const call = (route: Parameters<DialDeps['call']>[0], body: Record<string, unknown>) =>
    deps.call(route, body).catch(() => ({ status: 0, body: null }))
  const opened = await call('rtc/open', { ...target })
  const session: unknown = opened.body?.session
  const ice = opened.body?.ice_servers
  if (opened.status !== 200) throw new Error(refused(opened.status))
  if (typeof session !== 'string' || !Array.isArray(ice?.urls)) throw new Error('signaling')

  const send = (message: Record<string, unknown>, keepalive = false) =>
    deps.call('rtc/send', { ...target, message: { session, ...message } }, keepalive).catch(() => ({ status: 0, body: null }))
  let told = false
  /// Free the session at the relay and the runner, once, saying why. Sent
  /// with keepalive: a page that is going away still gets it out, and the
  /// runner ends the session then instead of 30 s later, when ICE's consent
  /// check gives up on a page that stopped answering (ov-1623).
  const end = (why = 'closed') => {
    if (told) return
    told = true
    unlisten()
    void send({ type: 'end', reason: why }, true)
  }

  const server: RTCIceServer = { urls: ice.urls }
  if (typeof ice.username === 'string' && typeof ice.credential === 'string') {
    server.username = ice.username
    server.credential = ice.credential
  }
  /// Leaving the page ends the session at the runner: the relay is told now,
  /// and the connection closes once the wasm client's last word over it
  /// (reconnect.ts's `leave`) has had its microtasks (page-leave.ts). The
  /// close is what the runner hears from a link of any age: the relay drops
  /// an `end` for a session past its signaling lifetime.
  let unlisten = () => {}
  const pc = deps.peer({ iceServers: [server] })
  const channel = pc.createDataChannel(LABEL)
  channel.binaryType = 'arraybuffer'

  /// The runner's relayed addresses, from its answer and its candidates.
  const relays = new Set<string>()
  const noteRelay = (line: string) => {
    const address = relayAddress(line)
    if (address) relays.add(address)
  }

  const queue: Uint8Array[] = []
  let waiting: ((bytes: Uint8Array | null) => void) | null = null
  let over = false
  /// No more bytes will arrive: reads answer what is queued, then null.
  const finish = () => {
    if (over) return
    over = true
    waiting?.(null)
    waiting = null
  }

  const conn: RunnerConn = {
    read() {
      const next = queue.shift()
      if (next) return Promise.resolve(next)
      return over ? Promise.resolve(null) : new Promise(resolve => (waiting = resolve))
    },
    write(bytes) {
      if (over || channel.readyState !== 'open') return // platform copy: RTCDataChannel's own state, not a runner word
      try {
        // `slice` copies: the caller's bytes may be a view into wasm memory.
        for (let at = 0; at < bytes.length; at += CHUNK) channel.send(bytes.slice(at, at + CHUNK))
      } catch {
        // A stream with a hole in it is no stream.
        conn.close()
      }
    },
    close(why?: string) {
      // The runner hears first, so a DTLS goodbye never beats the word.
      end(why)
      finish()
      queue.length = 0
      channel.close()
      pc.close()
    },
    async path() {
      if (over) return null
      return await pc.getStats().then(
        report => pathOf(report, relays),
        () => null,
      )
    },
  }

  unlisten =
    deps.leaving?.(() => {
      end('page-leave')
      afterMicrotasks(() => conn.close('page-leave'))
    }) ?? unlisten

  return await new Promise<RunnerConn>((resolve, reject) => {
    /// Null while dialing, then when the channel opened.
    let openedAt: number | null = null
    let failed = false
    let timer: ReturnType<typeof setTimeout>
    const noPath = () => (ice.stun_only ? 'no_relay' : 'no_path')
    const fail = (word: string) => {
      if (failed || openedAt !== null) return
      failed = true
      clearTimeout(timer)
      finish()
      pc.close()
      end()
      reject(new Error(word))
    }
    const wait = (ms: number, word: () => string) => {
      clearTimeout(timer)
      timer = setTimeout(() => fail(word()), ms)
    }
    /// Whether candidates still matter: while dialing, and a while after.
    const signaling = () => !failed && !over && (openedAt === null || Date.now() - openedAt < UPGRADE_MS)

    channel.onmessage = e => {
      if (over) return
      const bytes = new Uint8Array(e.data as ArrayBuffer)
      if (waiting) {
        waiting(bytes)
        waiting = null
      } else queue.push(bytes)
    }
    channel.onopen = () => {
      if (failed) return
      openedAt = Date.now()
      clearTimeout(timer)
      resolve(conn)
    }
    channel.onclose = () => (openedAt === null ? fail(noPath()) : finish())
    pc.onconnectionstatechange = () => {
      // `disconnected` can come back by itself; the wasm client's probe
      // decides how long that may take (crates/web/src/liveness.rs).
      if (pc.connectionState !== 'failed' && pc.connectionState !== 'closed') return // platform copy: RTCPeerConnection's own states, not runner words
      if (openedAt === null) fail(noPath())
      else finish()
    }

    // The offer goes first: the runner has nowhere to put a candidate for a
    // session whose offer it hasn't had. Gathering starts before it leaves.
    let offerSent!: () => void
    const offered = new Promise<void>(done => (offerSent = done))
    pc.onicecandidate = e => {
      const found = e.candidate
      void offered.then(() => {
        if (!signaling()) return
        void send({ type: 'candidate', candidate: found?.candidate ?? '', sdpMid: found?.sdpMid ?? null, sdpMLineIndex: found?.sdpMLineIndex ?? null })
      })
    }

    const listen = async () => {
      let cursor = 0
      let misses = 0
      /// The runner's candidates that arrived before its answer.
      const early: RTCIceCandidateInit[] = []
      let answered = false
      const add = (candidate: RTCIceCandidateInit) => pc.addIceCandidate(candidate).catch(() => {})
      while (signaling()) {
        const reply = await call('rtc/poll', { runner: target.runner, session, after: cursor, wait: POLL_WAIT_S })
        if (!signaling()) return
        // The relay checks the device again at every poll (ov-1541), so these
        // two are its answer, not a miss.
        if (reply.status === 404 || reply.status === 401) return fail(refused(reply.status))
        if (reply.status !== 200 || !Array.isArray(reply.body?.messages)) {
          if (++misses >= POLL_FAILURES) return fail('signaling')
          await sleep(POLL_GAP_MS * misses)
          continue
        }
        misses = 0
        cursor = reply.body.cursor
        for (const message of reply.body.messages) {
          if (message.type === 'answer' && !answered) { // platform copy: the signaling contract's WebRTC message type, not a runner word
            String(message.sdp)
              .split('\n')
              .filter(line => line.startsWith('a=candidate:'))
              .forEach(noteRelay)
            try {
              await pc.setRemoteDescription({ type: 'answer', sdp: message.sdp })
            } catch {
              return fail('no_path')
            }
            answered = true
            if (openedAt === null) wait(OPEN_WAIT_MS, noPath)
            for (const candidate of early.splice(0)) await add(candidate)
          } else if (message.type === 'candidate' && message.candidate) {
            noteRelay(message.candidate)
            const candidate = { candidate: message.candidate, sdpMid: message.sdpMid, sdpMLineIndex: message.sdpMLineIndex }
            if (answered) await add(candidate)
            else early.push(candidate)
          } else if (message.type === 'end') {
            return fail(endedWord(message.reason))
          }
        }
        if (reply.body.ended) return fail('no_path')
        if (!reply.body.messages.length) await sleep(POLL_GAP_MS)
      }
    }

    void (async () => {
      wait(ANSWER_WAIT_MS, () => 'no_answer')
      await pc.setLocalDescription(await pc.createOffer())
      const offer = await send({ type: 'offer', sdp: pc.localDescription?.sdp ?? '' })
      if (offer.status !== 200) return fail(refused(offer.status))
      offerSent()
      await listen()
    })().catch(() => fail('no_path'))
  })
}
