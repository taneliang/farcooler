// The SSH stream over a WebRTC data channel (src/client/tunnel.ts, ov-1536):
// the page's side of the signaling contract, against a scripted relay and a
// scripted peer connection. The real thing runs in the browser walks
// (test/browser/paths-part.mjs); this is what only a script can make happen on
// demand: the orders, the refusals, the timeouts and the end of a stream.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LEAVE_HOPS } from '../src/client/page-leave'
import { ANSWER_WAIT_MS, CHUNK, dial, GATHER_MS, OPEN_WAIT_MS, PATH_QUIET_MS, pathCount, pathOf, QUIET_MS, reach, RESTART_WAIT_MS, UPGRADE_MS } from '../src/client/tunnel'

const SESSION = '0123456789abcdef0123456789abcdef'
/// A restart's session (ov-1653).
const SESSION2 = 'fedcba9876543210fedcba9876543210'
const TARGET = { runner: 'runner-a', device: 'device-a' }
const ICE = { session: SESSION, type: 'ice_servers', urls: ['stun:stun.cloudflare.com:3478', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c', ttl: 3600 }

/// What a browser finds at once: a relayed address, which the offer waits a moment for (ov-2365).
const EARLY = 'candidate:1 1 udp 41885439 192.0.2.1 50000 typ relay raddr 0.0.0.0 rport 0'

class FakeChannel {
  readyState = 'connecting'
  binaryType = 'blob'
  sent: Uint8Array[] = []
  closed = false
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((e: { data: ArrayBuffer }) => void) | null = null
  constructor(public label: string) {}
  send(bytes: Uint8Array) {
    this.sent.push(bytes.slice())
  }
  close() {
    this.closed = true
    this.readyState = 'closed'
  }
  open() {
    this.readyState = 'open'
    this.onopen?.()
  }
  receive(...bytes: number[]) {
    this.onmessage?.({ data: new Uint8Array(bytes).buffer })
  }
}

class FakePeer {
  channels: FakeChannel[] = []
  connectionState = 'new'
  remote: { type: string; sdp: string } | null = null
  added: unknown[] = []
  closed = false
  onicecandidate: ((e: { candidate: { candidate: string; sdpMid: string; sdpMLineIndex: number } | null }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  stats = new Map<string, any>()
  restarts = 0
  constructor(public config: RTCConfiguration) {}
  getConfiguration() {
    return this.config
  }
  setConfiguration(config: RTCConfiguration) {
    this.config = config
  }
  restartIce() {
    this.restarts++
  }
  createDataChannel(label: string) {
    const channel = new FakeChannel(label)
    this.channels.push(channel)
    return channel
  }
  async createOffer(options?: { iceRestart?: boolean }) {
    return { type: 'offer', sdp: options?.iceRestart ? 'v=0 restart' : 'v=0 offer' }
  }
  localDescription: { type: string; sdp: string } | null = null
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d
    // A browser starts gathering here, before the offer has left, and writes what it finds in the description.
    for (const found of this.finds) this.gather(found)
  }
  finds: string[] = [EARLY]
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remote = d
  }
  async addIceCandidate(c: unknown) {
    if (!this.remote) throw new Error('no remote description')
    this.added.push(c)
  }
  gather(candidate: string | null) {
    this.onicecandidate?.({ candidate: candidate === null ? null : { candidate, sdpMid: '0', sdpMLineIndex: 0 } })
  }
  state(state: string) {
    this.connectionState = state
    this.onconnectionstatechange?.()
  }
  async getStats() {
    return this.stats
  }
  close() {
    this.closed = true
    this.connectionState = 'closed'
  }
}

type Answer = { status: number; body: any }

/// The relay, as services/relay/src/signal.ts answers: `say` queues what the
/// runner sent, and a waiting poll gets it.
function fakeRelay(options: { open?: Answer; send?: (message: any) => Answer; ice?: object } = {}) {
  const calls: { route: string; body: any; keepalive?: boolean }[] = []
  const queue: { seq: number; message: any }[] = []
  /// The sessions `open` hands out, in order: the dial's, then a restart's.
  const sessions = [SESSION, SESSION2]
  let opens = 0
  let waiting: (() => void) | null = null
  let seq = 0
  const call = async (route: string, body: any, keepalive?: boolean): Promise<Answer> => {
    calls.push(keepalive ? { route, body, keepalive } : { route, body })
    if (route === 'rtc/open') {
      const session = sessions[Math.min(opens++, sessions.length - 1)]
      return options.open ?? { status: 200, body: { session, ice_servers: { ...(options.ice ?? ICE), session } } }
    }
    if (route === 'rtc/send') return options.send?.(body.message) ?? { status: 200, body: { ok: true } }
    const mine = () => queue.filter(q => q.seq > body.after && q.message.session === body.session)
    if (!mine().length) {
      await new Promise<void>(resolve => {
        waiting = resolve
        setTimeout(resolve, body.wait * 1000)
      })
    }
    const due = mine()
    return { status: 200, body: { messages: due.map(q => q.message), cursor: due.at(-1)?.seq ?? body.after, ended: due.some(q => q.message.type === 'end') } }
  }
  return {
    call,
    calls,
    sent: () => calls.filter(c => c.route === 'rtc/send').map(c => c.body.message),
    say(message: object, session = SESSION) {
      queue.push({ seq: ++seq, message: { session, ...message } })
      waiting?.()
      waiting = null
    },
  }
}

function start(relay = fakeRelay()) {
  const peers: FakePeer[] = []
  /// The page's `pagehide` listeners, as the dial registers them.
  const hides = new Set<(persisted: boolean) => void>()
  const dialing = dial(
    {
      call: relay.call,
      peer: config => {
        const peer = new FakePeer(config)
        peers.push(peer)
        return peer as unknown as RTCPeerConnection
      },
      leaving: listener => {
        hides.add(listener)
        return () => void hides.delete(listener)
      },
    },
    TARGET,
  )
  // A rejection nobody has awaited yet isn't unhandled.
  dialing.catch(() => {})
  const hide = (persisted: boolean) => [...hides].forEach(l => l(persisted))
  return { relay, dialing, peers, peer: () => peers[0]!, hides, hide }
}

const settle = () => vi.advanceTimersByTimeAsync(0)

async function connected() {
  const t = start()
  await settle()
  t.relay.say({ type: 'answer', sdp: 'v=0 answer' })
  await settle()
  t.peer().channels[0]!.open()
  const conn = await t.dialing
  return { ...t, conn, channel: t.peer().channels[0]! }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('dialing a runner', () => {
  it('opens a session, hands the browser its ICE servers, and asks for the channel the runner splices', async () => {
    const t = start()
    await settle()
    expect(t.relay.calls[0]).toEqual({ route: 'rtc/open', body: TARGET })
    expect(t.peer().config.iceServers).toEqual([{ urls: ICE.urls, username: 'u', credential: 'c' }])
    expect(t.peer().config.iceTransportPolicy).toBeUndefined()
    expect(t.peer().channels.map(c => c.label)).toEqual(['ssh'])
    expect(t.peer().channels[0]!.binaryType).toBe('arraybuffer')
  })

  it('gives no credential to a STUN-only server list', async () => {
    const t = start(fakeRelay({ ice: { urls: ['stun:stun.cloudflare.com:3478'], ttl: 3600, stun_only: 'no_key' } }))
    await settle()
    expect(t.peer().config.iceServers).toEqual([{ urls: ['stun:stun.cloudflare.com:3478'] }])
  })

  it('sends the offer before any candidate, since the runner drops one for a session it has no offer for', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => (release = resolve))
    const relay = fakeRelay()
    const plain = relay.call
    relay.call = async (route, body) => {
      const answer = plain(route, body)
      if (route === 'rtc/send' && body.message.type === 'offer') await held
      return answer
    }
    const t = start(relay)
    await settle()
    expect(relay.sent().map(m => m.type)).toEqual(['offer'])
    release()
    await settle()
    expect(relay.sent()).toEqual([
      { session: SESSION, type: 'offer', sdp: 'v=0 offer' },
      { session: SESSION, type: 'candidate', candidate: EARLY, sdpMid: '0', sdpMLineIndex: 0 },
    ])
    t.peer().gather(null)
    await settle()
    expect(relay.sent().at(-1)).toEqual({ session: SESSION, type: 'candidate', candidate: '', sdpMid: null, sdpMLineIndex: null })
    for (const sent of relay.calls.filter(c => c.route === 'rtc/send')) expect(sent.body).toMatchObject(TARGET)
  })

  /// A dial whose peer finds nothing by itself: the test says what it finds, and whether the description has it.
  async function gathering(relay = fakeRelay()) {
    let pc!: FakePeer
    const dialing = dial({ call: relay.call, peer: config => ((pc = new FakePeer(config)).finds = [], pc as unknown as RTCPeerConnection) }, TARGET)
    dialing.catch(() => {})
    await settle()
    const find = (candidate: string) => {
      pc.localDescription!.sdp += `\r\na=${candidate}`
      pc.gather(candidate)
    }
    return { relay, find }
  }

  it('puts what gathering found in the offer, so no candidate waits for the relay to answer it (ov-2365)', async () => {
    const { relay, find } = await gathering()
    const host = 'candidate:2 1 udp 2122260223 192.0.2.9 50001 typ host'
    find(host)
    await settle()
    expect(relay.sent()).toEqual([])
    find(EARLY)
    await settle()
    expect(relay.sent()).toEqual([{ session: SESSION, type: 'offer', sdp: `v=0 offer\r\na=${host}\r\na=${EARLY}` }])
  })

  it('waits no longer than GATHER_MS for a relayed address, and sends a later one by itself', async () => {
    const { relay, find } = await gathering()
    await vi.advanceTimersByTimeAsync(GATHER_MS - 1)
    expect(relay.sent()).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(relay.sent().map(m => m.type)).toEqual(['offer'])
    find(EARLY)
    await settle()
    expect(relay.sent().at(-1)).toMatchObject({ type: 'candidate', candidate: EARLY })
  })

  it('asks for the answer without waiting for the relay to say the offer went (ov-2365)', async () => {
    const relay = fakeRelay()
    const plain = relay.call
    relay.call = async (route, body) => {
      const answer = plain(route, body)
      if (route === 'rtc/send') await new Promise(() => {})
      return answer
    }
    const t = start(relay)
    await settle()
    relay.say({ type: 'answer', sdp: 'v=0 answer' })
    await settle()
    expect(t.peer().remote).toEqual({ type: 'answer', sdp: 'v=0 answer' })
  })

  it('holds a runner candidate that beats the answer until the answer is set', async () => {
    const t = start()
    await settle()
    t.relay.say({ type: 'candidate', candidate: 'candidate:runner-1', sdpMid: '0', sdpMLineIndex: 0 })
    await settle()
    expect(t.peer().added).toEqual([])
    t.relay.say({ type: 'answer', sdp: 'v=0 answer' })
    await vi.advanceTimersByTimeAsync(300)
    expect(t.peer().remote).toEqual({ type: 'answer', sdp: 'v=0 answer' })
    expect(t.peer().added).toEqual([{ candidate: 'candidate:runner-1', sdpMid: '0', sdpMLineIndex: 0 }])
  })

  it('keeps taking candidates for a while after the channel opens, so a relayed path can become direct, then stops asking', async () => {
    const { relay, peer } = await connected()
    relay.say({ type: 'candidate', candidate: 'candidate:late-host', sdpMid: '0', sdpMLineIndex: 0 })
    await vi.advanceTimersByTimeAsync(300)
    expect(peer().added).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(UPGRADE_MS + 25_000)
    const polls = relay.calls.filter(c => c.route === 'rtc/poll').length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(relay.calls.filter(c => c.route === 'rtc/poll')).toHaveLength(polls)
    // The session isn't ended while the channel is up: the runner would close it.
    expect(relay.sent().filter(m => m.type === 'end')).toEqual([])
  })

  it.each([
    [{ status: 404, body: { error: 'not found' } }, 'not_enrolled'],
    [{ status: 503, body: { error: 'runner_offline' } }, 'runner_offline'],
    [{ status: 429, body: { error: 'busy' } }, 'busy'],
    [{ status: 401, body: { error: 'signed out' } }, 'signed_out'],
    [{ status: 502, body: { error: 'unreachable' } }, 'signaling'],
  ])('says why the relay refused to open: %j is %s', async (open, word) => {
    const t = start(fakeRelay({ open }))
    await expect(t.dialing).rejects.toThrow(new Error(word))
    expect(t.peers).toEqual([])
  })

  it('says so when the offer cannot be sent, and lets go of the peer connection', async () => {
    const t = start(fakeRelay({ send: m => (m.type === 'offer' ? { status: 503, body: { error: 'runner_offline' } } : { status: 200, body: {} }) }))
    await expect(t.dialing).rejects.toThrow('runner_offline')
    expect(t.peer().closed).toBe(true)
  })

  it.each([
    ['not_enrolled', 'not_enrolled'],
    ['revoked', 'not_enrolled'],
    ['busy', 'busy'],
    ['no_sshd', 'no_sshd'],
    // The relay's own two reasons: this device lost access, or the runner's
    // token did, which leaves the relay with no runner to reach (ov-1541).
    ['runner_revoked', 'runner_offline'],
    // A runner that is stopping refuses new sessions until it's back (ov-1674):
    // the same runner, so it's offline, not one to forget.
    ['stopping', 'runner_offline'],
    ['bad_offer', 'no_path'],
    ['timeout', 'no_path'],
  ])('a runner that ends the session with %s is %s', async (reason, word) => {
    const t = start()
    await settle()
    t.relay.say({ type: 'end', reason })
    await expect(t.dialing).rejects.toThrow(new Error(word))
    expect(t.peer().closed).toBe(true)
  })

  it.each([
    [404, 'not_enrolled'],
    [401, 'signed_out'],
  ])('a poll the relay refuses with %i is %s at once, not a network miss', async (status, word) => {
    const relay = fakeRelay()
    let polls = 0
    const t = start({ ...relay, call: async (route: string, body: any) => (route === 'rtc/poll' ? (polls++, { status, body: null }) : relay.call(route, body)) })
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(t.dialing).rejects.toThrow(new Error(word))
    expect(polls).toBe(1)
    expect(t.peer().closed).toBe(true)
  })

  it('keeps polling through two failed polls, and gives up on the third as signaling', async () => {
    const relay = fakeRelay()
    let polls = 0
    const t = start({ ...relay, call: async (route: string, body: any) => (route === 'rtc/poll' ? (polls++, { status: 502, body: null }) : relay.call(route, body)) })
    await vi.advanceTimersByTimeAsync(5_000)
    await expect(t.dialing).rejects.toThrow(new Error('signaling'))
    expect(polls).toBe(3)
  })

  it('gives up with no_answer when the runner says nothing, and ends the session', async () => {
    const t = start()
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS - 1)
    expect(t.peer().closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await expect(t.dialing).rejects.toThrow('no_answer')
    expect(t.peer().closed).toBe(true)
    await settle()
    expect(t.relay.sent().at(-1)).toMatchObject({ type: 'end', session: SESSION })
  })

  it.each([
    [ICE, 'no_path'],
    [{ urls: ['stun:stun.cloudflare.com:3478'], ttl: 3600, stun_only: 'no_key' }, 'no_relay'],
  ])('gives up when the answer came and no path opened (%#)', async (ice, word) => {
    const t = start(fakeRelay({ ice }))
    await settle()
    t.relay.say({ type: 'answer', sdp: 'v=0 answer' })
    await vi.advanceTimersByTimeAsync(OPEN_WAIT_MS + 300)
    await expect(t.dialing).rejects.toThrow(new Error(word))
  })

  it('fails at once when ICE gives up', async () => {
    const t = start()
    await settle()
    t.peer().state('failed')
    await expect(t.dialing).rejects.toThrow('no_path')
  })
})

describe('the stream', () => {
  it('reads what arrives, in order, and null once the channel closes, after what is queued', async () => {
    const { conn, channel } = await connected()
    channel.receive(1, 2)
    channel.receive(3)
    channel.onclose?.()
    expect(await conn.read()).toEqual(new Uint8Array([1, 2]))
    expect(await conn.read()).toEqual(new Uint8Array([3]))
    expect(await conn.read()).toBeNull()
    expect(await conn.read()).toBeNull()
  })

  it('says when the path goes after the channel opened, and waits for a restart or a close rather than end (ov-1653)', async () => {
    const { conn, peer } = await connected()
    const troubles: string[] = []
    conn.watch(state => void troubles.push(state))
    const waiting = conn.read()
    let done = false
    void waiting.then(() => (done = true))
    peer().state('disconnected')
    peer().state('failed')
    await settle()
    expect(troubles).toEqual(['disconnected', 'failed'])
    expect(done).toBe(false)
    expect(conn.connected()).toBe(false)
    conn.close()
    expect(await waiting).toBeNull()
  })

  it('cuts a long write into messages the channel takes, in order, and copies each', async () => {
    const { conn, channel } = await connected()
    const bytes = new Uint8Array(CHUNK * 2 + 5).map((_, i) => i % 251)
    const mine = bytes.slice()
    conn.write(mine)
    mine.fill(0) // The caller's view into wasm memory moves on.
    expect(channel.sent.map(m => m.length)).toEqual([CHUNK, CHUNK, 5])
    expect(Buffer.concat(channel.sent).equals(Buffer.from(bytes))).toBe(true)
  })

  it('ends the stream rather than drop bytes when the channel refuses a write', async () => {
    const { conn, channel } = await connected()
    channel.send = () => {
      throw new Error('OperationError')
    }
    conn.write(new Uint8Array([1]))
    expect(await conn.read()).toBeNull()
  })

  it('close lets go of the channel and the connection, and tells the runner once', async () => {
    const { conn, channel, peer, relay } = await connected()
    conn.close()
    conn.close()
    await settle()
    expect(channel.closed).toBe(true)
    expect(peer().closed).toBe(true)
    expect(await conn.read()).toBeNull()
    expect(relay.sent().filter(m => m.type === 'end')).toEqual([{ session: SESSION, type: 'end', reason: 'closed' }])
    conn.write(new Uint8Array([1]))
    expect(channel.sent).toEqual([])
  })

  // ov-1623: a page that went away without a word left the runner waiting out
  // ICE's 30 s consent check, and logging a silent socket-close.
  it('tells the runner why it closed, with a request that outlives the page', async () => {
    const { conn, relay, hides } = await connected()
    conn.close('replaced')
    await settle()
    const ends = relay.calls.filter(c => c.route === 'rtc/send' && c.body.message.type === 'end')
    expect(ends).toEqual([{ route: 'rtc/send', body: { ...TARGET, message: { session: SESSION, type: 'end', reason: 'replaced' } }, keepalive: true }])
    expect(hides.size).toBe(0)
  })

  it('tells the relay when the page goes away, then closes the connection once the link has had its say', async () => {
    const { conn, channel, peer, relay, hide, hides } = await connected()
    hide(false)
    expect(relay.sent().filter(m => m.type === 'end')).toEqual([{ session: SESSION, type: 'end', reason: 'page-leave' }])
    // The wasm client's own last word still has the channel to go out on.
    expect(channel.closed).toBe(false)
    expect(peer().closed).toBe(false)
    expect(hides.size).toBe(0)
    // Closed within microtasks, not a task: an unloading page runs no more.
    for (let i = 0; i < LEAVE_HOPS + 4; i++) await Promise.resolve()
    expect(channel.closed).toBe(true)
    expect(peer().closed).toBe(true)
    conn.close()
    expect(relay.sent().filter(m => m.type === 'end')).toHaveLength(1)
  })

  // ov-1623 send-back: the relay drops an `end` for a session past its
  // signaling lifetime (services/relay/src/signal.ts: 5 min after the last
  // message, 10 at most), answering 404. The usual case, a tab closed after
  // long use, then reached the runner only by ICE giving up 30 s on. The
  // close, a DTLS close_notify, reaches it whatever the link's age; the door
  // logs it as peer_closed (crates/rtc/tests/a_page_that_leaves.rs).
  it('closes a link older than its relay session when the page goes away, though the relay drops the word', async () => {
    const relay = fakeRelay({ send: m => (m.type === 'end' ? { status: 404, body: { error: 'no_session' } } : { status: 200, body: { ok: true } }) })
    const t = start(relay)
    await settle()
    t.relay.say({ type: 'answer', sdp: 'v=0 answer' })
    await settle()
    t.peer().channels[0]!.open()
    await t.dialing
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    t.hide(false)
    for (let i = 0; i < LEAVE_HOPS + 4; i++) await Promise.resolve()
    expect(t.peer().channels[0]!.closed).toBe(true)
    expect(t.peer().closed).toBe(true)
  })

  it('closes the connection of a page kept in the back-forward cache, the same way', async () => {
    const { channel, peer, relay, hide } = await connected()
    hide(true)
    await settle()
    expect(relay.sent().filter(m => m.type === 'end')).toEqual([{ session: SESSION, type: 'end', reason: 'page-leave' }])
    expect(channel.closed).toBe(true)
    expect(peer().closed).toBe(true)
  })

  it('tells the runner when the page goes away while it is still dialing', async () => {
    const t = start()
    await settle()
    t.hide(false)
    await settle()
    expect(t.relay.sent().filter(m => m.type === 'end')).toEqual([{ session: SESSION, type: 'end', reason: 'page-leave' }])
  })

  it('stops listening for the page going away once a dial fails', async () => {
    const t = start()
    await settle()
    t.relay.say({ type: 'end', reason: 'busy' })
    await expect(t.dialing).rejects.toThrow('busy')
    expect(t.hides.size).toBe(0)
  })
})

describe('a restart, after a network change (ov-1653)', () => {
  async function restarting() {
    const t = await connected()
    t.peer().state('connected')
    t.peer().state('disconnected')
    const restart = t.conn.restart()
    restart.catch(() => {})
    await settle()
    return { ...t, restart }
  }

  it('signals an ICE restart of the same connection on a new session that names the first, with fresh servers', async () => {
    const { relay, peer, restart, conn, channel } = await restarting()
    expect(relay.calls.filter(c => c.route === 'rtc/open')).toHaveLength(2)
    expect(peer().restarts).toBe(1)
    expect(peer().config.iceServers?.[0]).toMatchObject({ urls: ICE.urls, username: 'u', credential: 'c' })
    const offer = relay.sent().find(m => m.type === 'offer' && m.session === SESSION2)
    expect(offer).toEqual({ session: SESSION2, type: 'offer', sdp: 'v=0 restart', restart: SESSION })
    // The restart's candidates go on its own session, after its offer.
    peer().gather('candidate:after-restart')
    await settle()
    expect(relay.sent().at(-1)).toMatchObject({ session: SESSION2, type: 'candidate', candidate: 'candidate:after-restart' })

    relay.say({ type: 'answer', sdp: 'v=0 restart answer' }, SESSION2)
    relay.say({ type: 'candidate', candidate: 'candidate:runner-new', sdpMid: '0', sdpMLineIndex: 0 }, SESSION2)
    await settle()
    expect(peer().remote).toEqual({ type: 'answer', sdp: 'v=0 restart answer' })
    expect(peer().added).toContainEqual({ candidate: 'candidate:runner-new', sdpMid: '0', sdpMLineIndex: 0 })
    let done = false
    void restart.then(() => (done = true))
    await settle()
    expect(done).toBe(false)
    peer().state('connected')
    await restart
    expect(conn.connected()).toBe(true)
    // The same channel, the same stream.
    channel.receive(7)
    expect(await conn.read()).toEqual(new Uint8Array([7]))
    // And a close now tells the runner on the session it hears this one on.
    conn.close()
    expect(relay.sent().at(-1)).toEqual({ session: SESSION2, type: 'end', reason: 'closed' })
  })

  it('says quiet when nothing has arrived for QUIET_MS, once for each quiet stretch, before ICE has said anything', async () => {
    const { conn, channel } = await connected()
    const troubles: string[] = []
    conn.watch(state => void troubles.push(state))
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1_000)
    channel.receive(1)
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1_000)
    expect(troubles).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(troubles).toEqual(['quiet'])
    expect(conn.quietMs()).toBeGreaterThanOrEqual(QUIET_MS)
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2)
    expect(troubles).toEqual(['quiet'])
    channel.receive(2)
    await vi.advanceTimersByTimeAsync(QUIET_MS + 1_000)
    expect(troubles).toEqual(['quiet', 'quiet'])
    conn.close()
    await vi.advanceTimersByTimeAsync(QUIET_MS * 2)
    expect(troubles).toHaveLength(2)
  })

  it('says nothing of a quiet runner while the path still carries: its SCTP acks the probes (a busy runner)', async () => {
    const { conn, peer } = await connected()
    const troubles: string[] = []
    conn.watch(state => void troubles.push(state))
    let bytes = 0
    for (let ms = 0; ms < QUIET_MS * 3; ms += 1_000) {
      peer().stats = new Map([['pair', { type: 'candidate-pair', bytesReceived: (bytes += 40), responsesReceived: 3 }]])
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(troubles).toEqual([])
    // The path stops carrying: once it has been still for PATH_QUIET_MS, it is gone.
    await vi.advanceTimersByTimeAsync(PATH_QUIET_MS - 1_500)
    expect(troubles).toEqual([])
    await vi.advanceTimersByTimeAsync(2_000)
    expect(troubles).toEqual(['quiet'])
  })

  it('counts what every candidate pair received, and nothing without a pair', () => {
    const report = (rows: object[]) => new Map(rows.map((r, i) => [String(i), r])) as unknown as RTCStatsReport
    expect(pathCount(report([{ type: 'transport' }]))).toBeNull()
    expect(pathCount(report([{ type: 'candidate-pair', bytesReceived: 10, responsesReceived: 2 }, { type: 'candidate-pair', responsesReceived: 1 }]))).toBe(13)
  })

  it('asks once, however many times it is asked while one runs', async () => {
    const { relay, conn, restart } = await restarting()
    expect(conn.restart()).toBe(restart)
    await settle()
    expect(relay.calls.filter(c => c.route === 'rtc/open')).toHaveLength(2)
  })

  it('says when the runner has answered a restart, to everybody who asked, before the path is back (ov-2382)', async () => {
    const { relay, conn, peer, restart } = await restarting()
    const held: string[] = []
    void conn.restart(() => held.push('first'))
    await settle()
    expect(held).toEqual([])
    relay.say({ type: 'answer', sdp: 'v=0 restart answer' }, SESSION2)
    await settle()
    expect(held).toEqual(['first'])
    void conn.restart(() => held.push('late'))
    expect(held).toEqual(['first', 'late'])
    peer().state('connected')
    await restart
    expect(held).toEqual(['first', 'late'])
  })

  it('says no_session when the runner no longer holds the connection, and the stream is still the caller’s to close', async () => {
    const { relay, restart, conn } = await restarting()
    relay.say({ type: 'end', reason: 'no_session' }, SESSION2)
    await expect(restart).rejects.toThrow('no_session')
    expect(conn.connected()).toBe(false)
  })

  it('gives up with no_path when ICE is not back in time', async () => {
    const { relay, restart } = await restarting()
    relay.say({ type: 'answer', sdp: 'v=0 restart answer' }, SESSION2)
    await vi.advanceTimersByTimeAsync(RESTART_WAIT_MS + 10)
    await expect(restart).rejects.toThrow('no_path')
  })

  it('stops when the page closes the connection under it', async () => {
    const { restart, conn } = await restarting()
    conn.close()
    await expect(restart).rejects.toThrow('closed')
  })
})

describe('which path the connection is on', () => {
  const candidate = (id: string, candidateType: string) => [id, { id, type: 'local-candidate', candidateType }] as const
  const pair = (id: string, local: string, remote: string, more = {}) => [id, { id, type: 'candidate-pair', localCandidateId: local, remoteCandidateId: remote, state: 'succeeded', nominated: true, ...more }] as const
  const report = (...rows: (readonly [string, object])[]) => new Map(rows) as unknown as RTCStatsReport

  it('is direct for host and reflexive candidates on both ends', () => {
    expect(pathOf(report(['t', { type: 'transport', selectedCandidatePairId: 'p' }], pair('p', 'l', 'r'), candidate('l', 'srflx'), candidate('r', 'prflx')))).toBe('direct')
  })

  it('is a relay when either end is relayed', () => {
    for (const [l, r] of [['relay', 'host'], ['host', 'relay']]) {
      expect(pathOf(report(['t', { type: 'transport', selectedCandidatePairId: 'p' }], pair('p', 'l', 'r'), candidate('l', l!), candidate('r', r!)))).toBe('relay')
    }
  })

  it('reads the selected pair, not just a succeeded one', () => {
    expect(
      pathOf(report(['t', { type: 'transport', selectedCandidatePairId: 'b' }], pair('a', 'rl', 'r'), pair('b', 'l', 'r'), candidate('rl', 'relay'), candidate('l', 'host'), candidate('r', 'host'))),
    ).toBe('direct')
  })

  it('reads Firefox’s `selected` pair, which has no transport entry', () => {
    expect(
      pathOf(report(pair('a', 'l', 'r', { selected: false }), pair('b', 'rl', 'r', { selected: true }), candidate('rl', 'relay'), candidate('l', 'host'), candidate('r', 'host'))),
    ).toBe('relay')
  })

  it('falls back to the nominated pair, and says nothing with no pair', () => {
    expect(pathOf(report(pair('p', 'l', 'r'), candidate('l', 'host'), candidate('r', 'host')))).toBe('direct')
    expect(pathOf(report(['t', { type: 'transport' }]))).toBeNull()
  })

  // Firefox can reach the runner's TURN address before the runner's relay
  // candidate arrives. It then calls that remote `prflx` and keeps calling it
  // that (seen in test/browser/paths-part.mjs), though the bytes are relayed.
  const seenFirst = report(pair('p', 'l', 'r', { selected: true }), candidate('l', 'host'), ['r', { id: 'r', type: 'remote-candidate', candidateType: 'prflx', address: '203.0.113.9', port: 50123 }] as const)
  const relayLine = 'candidate:1 1 udp 41885439 203.0.113.9 50123 typ relay raddr 0.0.0.0 rport 0'

  it('is a relay when the runner signaled that remote address as its relay, however the browser met it', async () => {
    for (const how of ['trickled', 'in the answer'] as const) {
      const t = start()
      await settle()
      t.relay.say({ type: 'answer', sdp: how === 'in the answer' ? `v=0\r\na=${relayLine}\r\n` : 'v=0 answer' })
      if (how === 'trickled') t.relay.say({ type: 'candidate', candidate: relayLine, sdpMid: '0', sdpMLineIndex: 0 })
      await vi.advanceTimersByTimeAsync(300)
      t.peer().channels[0]!.open()
      const conn = await t.dialing
      t.peer().stats = seenFirst as unknown as Map<string, any>
      expect(await conn.path(), how).toBe('relay')
    }
  })

  it('stays direct for a peer-reflexive address no relay candidate names', async () => {
    const { conn, peer, relay } = await connected()
    // Another port on the TURN host, and a host candidate at the very address.
    relay.say({ type: 'candidate', candidate: relayLine.replace('50123', '50124'), sdpMid: '0', sdpMLineIndex: 0 })
    relay.say({ type: 'candidate', candidate: relayLine.replace('typ relay', 'typ host'), sdpMid: '0', sdpMLineIndex: 0 })
    await vi.advanceTimersByTimeAsync(300)
    peer().stats = seenFirst as unknown as Map<string, any>
    expect(await conn.path()).toBe('direct')
  })

  it('is asked of the connection', async () => {
    const { conn, peer } = await connected()
    expect(await conn.path()).toBeNull()
    peer().stats = report(pair('p', 'l', 'r'), candidate('l', 'relay'), candidate('r', 'host')) as unknown as Map<string, any>
    expect(await conn.path()).toBe('relay')
  })
})

// ov-1873: whether a runner answers, with nothing opened.
describe('reaching a runner', () => {
  const look = (relay = fakeRelay()) => {
    const peers: FakePeer[] = []
    const reached = reach(
      {
        call: relay.call,
        peer: config => {
          const peer = new FakePeer(config)
          peers.push(peer)
          return peer as unknown as RTCPeerConnection
        },
      },
      TARGET,
    ).then(() => 'answered', e => (e as Error).message)
    return { relay, reached, peers }
  }
  const ended = { session: SESSION, type: 'end', reason: 'closed' }

  it('answers once the runner does, gathers nothing, and gives its slot back', async () => {
    const t = look()
    await settle()
    expect(t.relay.sent()).toEqual([{ session: SESSION, type: 'offer', sdp: 'v=0 offer' }])
    t.relay.say({ type: 'answer', sdp: 'v=0 answer' })
    expect(await t.reached).toBe('answered')
    expect(t.peers[0]!.localDescription).toBeNull()
    expect(t.peers[0]!.remote).toBeNull()
    expect(t.peers[0]!.closed).toBe(true)
    expect(t.relay.calls.at(-1)).toEqual({ route: 'rtc/send', body: { ...TARGET, message: ended }, keepalive: true })
  })

  it('gives up on a runner whose socket is there and that never answers', async () => {
    const t = look()
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS)
    expect(await t.reached).toBe('no_answer')
    expect(t.relay.sent().at(-1)).toEqual(ended)
  })

  it.each([[503, 'runner_offline'], [404, 'not_enrolled'], [429, 'busy'], [401, 'signed_out'], [502, 'signaling']])('a session refused %i is %s', async (status, word) => {
    const t = look(fakeRelay({ open: { status, body: null } }))
    expect(await t.reached).toBe(word)
    expect(t.peers).toEqual([])
  })

  it.each([['device_busy', 'answered'], ['busy', 'answered'], ['not_enrolled', 'not_enrolled'], ['stopping', 'runner_offline']])('a runner that ends it %s: %s', async (reason, said) => {
    const t = look()
    await settle()
    t.relay.say({ type: 'end', reason })
    expect(await t.reached).toBe(said)
  })
})
