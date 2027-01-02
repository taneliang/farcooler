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
/// - **A network change moves the connection, it doesn't end it** (ov-1653).
///   `restart` opens a new signaling session that names the first one, sends
///   an ICE restart's offer on it, and trickles there: the peer connection,
///   its data channel and the SSH inside stay as they are, and the runner
///   moves its end to match (crates/rtc's door). After the channel opens, ICE
///   failing ends nothing by itself: it says so (`watch`), and
///   reconnect.ts restarts, or closes the connection and dials a new one.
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
  /// Move the connection to the network the device is on now: an ICE restart,
  /// signaled on a session of its own (ov-1653). Resolves once ICE is
  /// connected again; rejects with a word (`no_session` when the runner no
  /// longer holds this connection, `no_path`, a refusal's) when it can't be.
  /// One at a time: a second call while one runs answers the same promise.
  /// `held` is told once the runner has answered, so it holds the connection
  /// and only the path is waited for (ov-2382).
  restart(held?: () => void): Promise<void>
  /// Whether ICE has a working path right now.
  connected(): boolean
  /// Call `listener` when the path looks lost after the channel opened: ICE says
  /// `disconnected` (which may pass by itself) or `failed`, or nothing has
  /// arrived for `QUIET_MS` (`quiet`), which is the first sign in browsers
  /// whose ICE takes longer to say. The stream goes on; a restart, or a
  /// close, is the caller's. A method, not a property the caller sets: a
  /// minifier took a property set only from outside this module for its
  /// initial null and dropped every call to it.
  watch(listener: (state: string) => void): void
  /// Milliseconds since anything arrived, or since the channel opened.
  quietMs(): number
  /// Asked of the connection each time, since ICE may move to a better path.
  /// Null while it can't say.
  path(): Promise<Path | null>
  /// Close, telling the runner why (`closed` when not said): one of
  /// `farcooler_protocol::link_ending`'s words, `page-leave` or `replaced`
  /// (ov-1623). The runner logs any other word as `other`.
  close(why?: string): void
  /// What `close` tells the runner when its caller gives no reason: the SSH
  /// client closes a sign-in the passkey didn't answer without one (ov-1903).
  blame?(why: string | undefined): void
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
/// The most an offer waits for this side's first relayed address, which then
/// goes in the offer itself (ov-2365). Each candidate sent after the offer
/// waits for the relay to answer the offer and then crosses by itself: 0.5 s
/// to 2.1 s, by the runner's log of a phone coming back. A TURN server near
/// the device gives an address in a fraction of that.
export const GATHER_MS = 200
/// How long after the channel opens candidates are still exchanged, so a
/// connection that opened through the relay can move to a direct path.
export const UPGRADE_MS = 5_000
/// How long a restart has, from asking the relay for a session to ICE
/// connected again: a TURN allocation on the new network after the direct
/// checks went unanswered, as `OPEN_WAIT_MS` allows a first dial, less what a
/// first dial spends on DTLS and SCTP, which a restart keeps.
export const RESTART_WAIT_MS = 15_000
/// How long nothing may arrive before the path is taken for lost. The wasm
/// client probes a link quiet for 3 s and gives it up at 9 s
/// (`Liveness::TUNNEL`); a probe a working path carries is answered in a
/// round trip, so 6 s quiet is a probe unanswered for 3 s, and leaves the
/// restart time to start before the 9 s rule would end the link. Chromium's
/// ICE did not say `disconnected` within those 9 s when its relay went
/// (paths-part.mjs's network change, ov-1653).
export const QUIET_MS = 6_000
/// How long the path itself must have carried nothing, as the peer
/// connection's stats count it, for that quiet to mean the path is gone. The
/// runner's SCTP acknowledges each probe the page sends, and ICE's consent
/// checks are answered, whether or not the runner's daemon is slow to reply:
/// so a busy runner (sleep-part.mjs's busy-runner-5s) keeps a path that carries,
/// and is left to the 9 s rule, while a path that is gone carries nothing at
/// all.
export const PATH_QUIET_MS = 4_000
/// How often the quiet is looked at.
const QUIET_LOOK_MS = 1_000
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
    // A restart naming a connection the runner no longer holds (ov-1653).
    case 'no_session':
      return 'no_session'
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

/// Whether `target` answers (ov-1873): offer it a connection, wait for its
/// word, and end there. Nothing opens: no path is tried, no TURN server is
/// used here, and the runner's sshd hears nothing, so a look costs it no
/// unauthenticated login (OpenSSH counts those against the address they come
/// from). The relay's `open` alone isn't enough: a runner that died without
/// closing its socket still looks connected there.
///
/// Resolves when the runner answers, or ends the session because it is full:
/// either way it is there. Rejects with the word a dial would give.
export async function reach(deps: DialDeps, target: Target): Promise<void> {
  const call = (route: Parameters<DialDeps['call']>[0], body: Record<string, unknown>, keepalive = false) =>
    deps.call(route, body, keepalive).catch(() => ({ status: 0, body: null }))
  const opened = await call('rtc/open', { ...target })
  if (opened.status !== 200) throw new Error(refused(opened.status))
  const session: unknown = opened.body?.session
  if (typeof session !== 'string') throw new Error('signaling')
  const send = (message: Record<string, unknown>, keepalive = false) => call('rtc/send', { ...target, message: { session, ...message } }, keepalive)
  // Made for its offer alone: with no local description set, it gathers nothing.
  const pc = deps.peer({})
  let over = false
  const answered = async () => {
    pc.createDataChannel(LABEL)
    const offer = await send({ type: 'offer', sdp: (await pc.createOffer()).sdp ?? '' })
    if (offer.status !== 200) throw new Error(refused(offer.status))
    let after = 0
    let misses = 0
    while (!over) {
      const reply = await call('rtc/poll', { runner: target.runner, session, after, wait: ANSWER_WAIT_MS / 1000 })
      if (reply.status === 404 || reply.status === 401) throw new Error(refused(reply.status))
      if (reply.status !== 200 || !Array.isArray(reply.body?.messages)) {
        if (++misses >= POLL_FAILURES) throw new Error('signaling')
        await sleep(POLL_GAP_MS * misses)
        continue
      }
      misses = 0
      after = reply.body.cursor
      for (const message of reply.body.messages) {
        if (message.type === 'answer') return // platform copy: the signaling contract's WebRTC message type, not a runner word
        if (message.type !== 'end') continue
        const word = endedWord(message.reason)
        if (word === 'not_enrolled' || word === 'runner_offline') throw new Error(word)
        return
      }
      if (reply.body.ended) throw new Error('no_answer')
      if (!reply.body.messages.length) await sleep(POLL_GAP_MS)
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('no_answer')), ANSWER_WAIT_MS)))
  try {
    await Promise.race([answered(), late])
  } finally {
    over = true
    clearTimeout(timer)
    pc.close()
    // Its slot at the relay and the runner, given back at once.
    void send({ type: 'end', reason: 'closed' }, true)
  }
}

/// Open a data channel to `target`'s sshd. `protocol` is the channel's
/// (shared/keep-stream.ts): none for sshd's bytes bare.
export async function dial(deps: DialDeps, target: Target, protocol?: string): Promise<RunnerConn> {
  const call = (route: Parameters<DialDeps['call']>[0], body: Record<string, unknown>) =>
    deps.call(route, body).catch(() => ({ status: 0, body: null }))
  const opened = await call('rtc/open', { ...target })
  const first: unknown = opened.body?.session
  const ice = opened.body?.ice_servers
  if (opened.status !== 200) throw new Error(refused(opened.status))
  if (typeof first !== 'string' || !Array.isArray(ice?.urls)) throw new Error('signaling')

  const sendOn = (on: string, message: Record<string, unknown>, keepalive = false) =>
    deps.call('rtc/send', { ...target, message: { session: on, ...message } }, keepalive).catch(() => ({ status: 0, body: null }))
  /// The signaling session the runner hears this connection on: the first,
  /// then each restart's.
  let session = first
  let told = false
  /// Free the session at the relay and the runner, once, saying why. Sent
  /// with keepalive: a page that is going away still gets it out, and the
  /// runner ends the session then instead of 30 s later, when ICE's consent
  /// check gives up on a page that stopped answering (ov-1623).
  const end = (why = 'closed') => {
    if (told) return
    told = true
    unlisten()
    void sendOn(session, { type: 'end', reason: why }, true)
  }

  /// Leaving the page ends the session at the runner: the relay is told now,
  /// and the connection closes once the wasm client's last word over it
  /// (reconnect.ts's `leave`) has had its microtasks (page-leave.ts). The
  /// close is what the runner hears from a link of any age: the relay drops
  /// an `end` for a session past its signaling lifetime.
  let unlisten = () => {}
  const pc = deps.peer({ iceServers: [serverOf(ice)] })
  const channel = protocol ? pc.createDataChannel(LABEL, { protocol }) : pc.createDataChannel(LABEL)
  channel.binaryType = 'arraybuffer'

  /// The runner's relayed addresses, from its answers and its candidates.
  const relays = new Set<string>()
  const noteRelay = (line: string) => {
    const address = relayAddress(line)
    if (address) relays.add(address)
  }

  const queue: Uint8Array[] = []
  let waiting: ((bytes: Uint8Array | null) => void) | null = null
  let over = false
  let blamed: string | undefined
  /// When something last arrived.
  let heardAt = Date.now()
  /// What the path had carried at the last look (`pathCount`), and when that
  /// last changed. Null where the stats don't say.
  let carried: number | null = null
  let carriedAt = Date.now()
  /// Whether `quiet` was said for this stretch of quiet.
  let saidQuiet = false
  let looking: ReturnType<typeof setInterval> | undefined
  /// No more bytes will arrive: reads answer what is queued, then null.
  const finish = () => {
    if (over) return
    over = true
    clearInterval(looking)
    waiting?.(null)
    waiting = null
  }

  /// One offer and its answer, on one signaling session: the first dial's,
  /// or a restart's.
  interface Round {
    session: string
    /// When this round's path came up: the channel opening, or ICE connected
    /// again after a restart. Candidates go on being exchanged for
    /// `UPGRADE_MS` after, so a relayed path can become direct.
    settledAt: number | null
    answered: boolean
    /// Told as `answered` turns true.
    onAnswer: () => void
    done: boolean
    offered: Promise<void>
    offerSent: () => void
    /// What gathering found before the offer was written down, null once it
    /// has been (`offerOf`).
    found: RTCIceCandidate[] | null
    /// Gathering has found a relayed address, or everything.
    enough: () => void
    gathered: Promise<void>
    fail: (word: string) => void
    settle: () => void
  }
  const round = (on: string): Round => {
    let offerSent!: () => void
    const offered = new Promise<void>(done => (offerSent = done))
    let enough!: () => void
    const gathered = new Promise<void>(done => (enough = done))
    return { session: on, settledAt: null, answered: false, onAnswer: () => {}, done: false, offered, offerSent, found: [], enough, gathered, fail: () => {}, settle: () => {} }
  }
  let current = round(first)
  /// Whether `r`'s candidates still matter: while it negotiates, and a while
  /// after. A later round takes over from it.
  const signaling = (r: Round) => !over && r === current && !(r.done && r.settledAt === null) && (r.settledAt === null || Date.now() - r.settledAt < UPGRADE_MS)

  let restarting: Promise<void> | null = null
  /// Who asked to hear that the runner answered the restart under way.
  const heldBy = new Set<() => void>()
  let trouble: (state: string) => void = () => {}
  const conn: RunnerConn = {
    watch(listener) {
      trouble = listener
    },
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
    blame(why) {
      blamed = why
    },
    close(why?: string) {
      // The runner hears first, so a DTLS goodbye never beats the word.
      end(why ?? blamed)
      finish()
      queue.length = 0
      current.fail('closed')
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
    connected() {
      return !over && pc.connectionState === 'connected' // platform copy: RTCPeerConnection's own state, not a runner word
    },
    quietMs() {
      return Date.now() - heardAt
    },
    restart(held) {
      if (held) heldBy.add(held)
      if (restarting && current.answered && !current.done) held?.()
      restarting ??= restartIce().finally(() => {
        restarting = null
        heldBy.clear()
      })
      return restarting
    },
  }

  unlisten =
    deps.leaving?.(() => {
      end('page-leave')
      afterMicrotasks(() => conn.close('page-leave'))
    }) ?? unlisten

  channel.onmessage = e => {
    if (over) return
    heardAt = Date.now()
    saidQuiet = false
    const bytes = new Uint8Array(e.data as ArrayBuffer)
    if (waiting) {
      waiting(bytes)
      waiting = null
    } else queue.push(bytes)
  }

  /// Read `r`'s session at the relay until it stops mattering: the runner's
  /// answer, its candidates, or its end.
  const listen = async (r: Round) => {
    let cursor = 0
    let misses = 0
    /// The runner's candidates that arrived before its answer.
    const early: RTCIceCandidateInit[] = []
    const add = (candidate: RTCIceCandidateInit) => pc.addIceCandidate(candidate).catch(() => {})
    while (signaling(r)) {
      const reply = await call('rtc/poll', { runner: target.runner, session: r.session, after: cursor, wait: POLL_WAIT_S })
      if (!signaling(r)) return
      // The relay checks the device again at every poll (ov-1541), so these
      // two are its answer, not a miss.
      if (reply.status === 404 || reply.status === 401) return r.fail(refused(reply.status))
      if (reply.status !== 200 || !Array.isArray(reply.body?.messages)) {
        if (++misses >= POLL_FAILURES) return r.fail('signaling')
        await sleep(POLL_GAP_MS * misses)
        continue
      }
      misses = 0
      cursor = reply.body.cursor
      for (const message of reply.body.messages) {
        if (message.type === 'answer' && !r.answered) { // platform copy: the signaling contract's WebRTC message type, not a runner word
          String(message.sdp)
            .split('\n')
            .filter(line => line.startsWith('a=candidate:'))
            .forEach(noteRelay)
          try {
            await pc.setRemoteDescription({ type: 'answer', sdp: message.sdp })
          } catch {
            return r.fail('no_path')
          }
          r.answered = true
          r.onAnswer()
          for (const candidate of early.splice(0)) await add(candidate)
          if (r !== first0 && conn.connected()) r.settle()
          else if (r === first0 && openedAt === null) wait(OPEN_WAIT_MS, noPath)
        } else if (message.type === 'candidate' && message.candidate) {
          noteRelay(message.candidate)
          const candidate = { candidate: message.candidate, sdpMid: message.sdpMid, sdpMLineIndex: message.sdpMLineIndex }
          if (r.answered) await add(candidate)
          else early.push(candidate)
        } else if (message.type === 'end') {
          return r.fail(endedWord(message.reason))
        }
      }
      if (reply.body.ended) return r.fail('no_path')
      if (!reply.body.messages.length) await sleep(POLL_GAP_MS)
    }
  }

  // The offer goes first: the runner has nowhere to put a candidate for a
  // session whose offer it hasn't had. Gathering starts before it leaves, and
  // what it finds in time is in the offer.
  const trickle = (r: Round, found: RTCIceCandidate | null) =>
    void r.offered.then(() => {
      if (!signaling(r)) return
      void sendOn(r.session, { type: 'candidate', candidate: found?.candidate ?? '', sdpMid: found?.sdpMid ?? null, sdpMLineIndex: found?.sdpMLineIndex ?? null })
    })
  pc.onicecandidate = e => {
    const found = e.candidate
    const r = current
    if (r.found && found) r.found.push(found)
    else trickle(r, found)
    if (!found || relayAddress(found.candidate)) r.enough()
  }
  /// `r`'s offer as it leaves, after at most `GATHER_MS` of gathering. What was
  /// found and isn't written in it follows by itself.
  const offerOf = async (r: Round): Promise<string> => {
    let late: ReturnType<typeof setTimeout> | undefined
    await Promise.race([r.gathered, new Promise<void>(done => (late = setTimeout(done, GATHER_MS)))])
    clearTimeout(late)
    const sdp = pc.localDescription?.sdp ?? ''
    for (const found of r.found ?? []) if (!sdp.includes(found.candidate)) trickle(r, found)
    r.found = null
    return sdp
  }
  /// Send `r`'s offer and hear its answer. The session is there to be read as
  /// soon as the relay opened it, so the first poll doesn't wait for the relay
  /// to say that it passed the offer on.
  const negotiate = async (r: Round, more: Record<string, unknown> = {}): Promise<void> => {
    const sdp = await offerOf(r)
    if (!signaling(r)) return
    const sent = sendOn(r.session, { type: 'offer', sdp, ...more }).then(offer => {
      if (offer.status !== 200) return r.fail(refused(offer.status))
      r.offerSent()
    })
    await Promise.all([sent, listen(r)])
  }

  /// Null while dialing, then when the channel opened.
  let openedAt: number | null = null
  let timer: ReturnType<typeof setTimeout>
  const noPath = () => (ice.stun_only ? 'no_relay' : 'no_path')
  const wait = (ms: number, word: () => string) => {
    clearTimeout(timer)
    timer = setTimeout(() => first0.fail(word()), ms)
  }
  const first0 = current

  pc.onconnectionstatechange = () => {
    const state = pc.connectionState
    if (state === 'connected' && current.answered) current.settle() // platform copy: RTCPeerConnection's own states, not runner words
    if (state === 'closed') return openedAt === null ? first0.fail(noPath()) : finish() // platform copy: RTCPeerConnection's own state
    if (state !== 'failed' && state !== 'disconnected') return // platform copy: RTCPeerConnection's own states
    if (openedAt === null) {
      // `disconnected` can come back by itself while dialing.
      if (state === 'failed') first0.fail(noPath()) // platform copy: RTCPeerConnection's own state
      return
    }
    // Once open, a lost path ends nothing here: the stream waits, and the
    // caller restarts ICE or closes (reconnect.ts). The wasm client's probe
    // still gives up on a silence nobody acts on (crates/web/src/liveness.rs).
    trouble(state)
  }

  /// An ICE restart on `pc`, signaled on a new session that names the first
  /// (ov-1653): the runner keys the connection by the session it was made on.
  async function restartIce(): Promise<void> {
    if (over || openedAt === null) throw new Error('closed')
    const o = await call('rtc/open', { ...target })
    if (o.status !== 200) throw new Error(refused(o.status))
    const next: unknown = o.body?.session
    const fresh = o.body?.ice_servers
    if (typeof next !== 'string') throw new Error('signaling')
    if (over) throw new Error('closed')
    // The relay minted fresh TURN credentials with the session: the first
    // ones may have run out, and the new network may need a relay.
    if (Array.isArray(fresh?.urls)) {
      try {
        pc.setConfiguration?.({ ...pc.getConfiguration?.(), iceServers: [serverOf(fresh)] })
      } catch {
        // The old servers still serve a path that needs none.
      }
    }
    const r = round(next)
    r.onAnswer = () => {
      for (const held of heldBy) held()
    }
    current.done = true
    current = r
    session = next
    return await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => r.fail('no_path'), RESTART_WAIT_MS)
      r.fail = word => {
        if (r.done) return
        r.done = true
        clearTimeout(deadline)
        reject(new Error(word))
      }
      r.settle = () => {
        if (r.done) return
        r.done = true
        r.settledAt = Date.now()
        clearTimeout(deadline)
        resolve()
      }
      void (async () => {
        pc.restartIce?.()
        await pc.setLocalDescription(await pc.createOffer({ iceRestart: true }))
        await negotiate(r, { restart: first })
      })().catch(() => r.fail('no_path'))
    })
  }

  return await new Promise<RunnerConn>((resolve, reject) => {
    first0.fail = (word: string) => {
      if (first0.done || openedAt !== null) return
      first0.done = true
      clearTimeout(timer)
      finish()
      pc.close()
      end()
      reject(new Error(word))
    }
    channel.onopen = () => {
      if (first0.done) return
      openedAt = Date.now()
      heardAt = openedAt
      first0.settledAt = openedAt
      first0.done = true
      clearTimeout(timer)
      const look = async () => {
        const count = await pc.getStats().then(pathCount, () => null)
        if (count !== null && count !== carried) {
          carried = count
          carriedAt = Date.now()
        }
        if (over || saidQuiet || restarting || Date.now() - heardAt < QUIET_MS) return
        if (count !== null && Date.now() - carriedAt < PATH_QUIET_MS) return
        saidQuiet = true
        trouble('quiet')
      }
      looking = setInterval(() => void look(), QUIET_LOOK_MS)
      resolve(conn)
    }
    channel.onclose = () => (openedAt === null ? first0.fail(noPath()) : finish())

    void (async () => {
      wait(ANSWER_WAIT_MS, () => 'no_answer')
      await pc.setLocalDescription(await pc.createOffer())
      await negotiate(first0)
    })().catch(() => first0.fail('no_path'))
  })
}

/// Everything the connection's candidate pairs have received: bytes, and
/// answers to ICE's checks. Only whether it changed matters. Null when the
/// stats list no pair.
export function pathCount(report: RTCStatsReport): number | null {
  let count: number | null = null
  report.forEach((row: any) => {
    if (row.type !== 'candidate-pair') return
    count = (count ?? 0) + (row.bytesReceived ?? 0) + (row.responsesReceived ?? 0)
  })
  return count
}

/// An ICE server as the relay hands one out.
function serverOf(ice: { urls: string[]; username?: unknown; credential?: unknown }): RTCIceServer {
  const server: RTCIceServer = { urls: ice.urls }
  if (typeof ice.username === 'string' && typeof ice.credential === 'string') {
    server.username = ice.username
    server.credential = ice.credential
  }
  return server
}
