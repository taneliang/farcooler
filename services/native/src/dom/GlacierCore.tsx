'use dom'

/// The core, hidden (ov-1963, ov-1964): a DOM component that draws nothing and
/// loads fc-web, the web client's own wasm (crates/web over crates/client), so
/// the native screens can call its pure functions, and so they have a real
/// runner. Hermes has no WebAssembly; the WebView has. The native side
/// (core/bridge.ts) sends each call through the imperative handle's `ask` and
/// hears it back through `answer`, a native action, with how long it took.
///
/// A runner is a session here, as in a browser tab: fc-web's `connectLocal`
/// over channels the native side holds (runner/wire.ts says why the sockets
/// are there), wrapped in the web client's own `runnerLink`
/// (services/web/src/client/glacier-link.ts) with fc-web's projections. Its
/// reads, follows, pages and writes are `link*` calls; its events go out
/// through `event`. A runner somewhere else (ov-2022) is dialed by the web
/// client's own `dial` (tunnel.ts), a WebRTC data channel from this page, and
/// signed in to by fc-web's `connect`. This page has no network of its own and
/// no keys: its signaling goes through `relay`, and each signature is asked for
/// with `passkeySign`, `sessionSign` or `removalSign` (runner/remote.ts says what they take).
/// The native side's `PushTransport` decides what to read.
///
/// The module's bytes come in the bundle (scripts/core-module.mjs), not as a
/// file beside it: a DOM component's page may be a file:// URL, which fetch
/// can't read, and an over-the-air update then carries the core with the
/// JavaScript.

import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from 'expo/dom'
import { useEffect, useRef, type Ref } from 'react'

import init, {
  boardFailure, connect, connectLocal, glacierAgents, glacierBoard, glacierBoardReads, glacierBoardWords, glacierLandings, glacierLandingsWords, glacierNeeds, glacierPlan, glacierPlanWords, glacierRows,
  glacierRowsFollow, glacierTicketWords, glacierWords, reviewApprovalResult, reviewFailure, sessionKeyNames, terminalInputChange, terminalKeyAction, workFailure, type WebRunner,
} from 'fc-web'
import WASM from 'fc-web-bytes'
import { runnerLink, type LinkedRunner, type Projections } from '@farcooler/web-client/glacier-link'
import type { LandingAt, PushLink, Repair, RowFile, Topic, Write } from '@farcooler/web-client/glacier/app'
import type { Signed } from '@farcooler/web-client/device'
import { unlessLate } from '@farcooler/web-client/passkey-prompt'
import { dial, type RunnerConn } from '@farcooler/web-client/tunnel'
import type { Answer, CoreCall, Fault } from '../core/bridge'
import { readRules } from '../core/terminal-rules'
import { comeBack, keep } from '../runner/back'
import { Downloads, type Take, type Wanted } from '../runner/downloads'
import type { Space } from '../runner/link'
import { linkReads } from '../runner/link-reads'
import type { Heard, PageCall } from '../runner/pages'
import { Uploads, type Piece, type Send } from '../runner/uploads'
import { fromBase64, toBase64 } from '../runner/wire'
import type { PasskeySignature, Signature } from '../signin/bridge-signers'
import { pageSession, type PageWords } from './page-sessions'

const PROJECTIONS: Projections = {
  agents: glacierAgents, engineSteps: true, needs: glacierNeeds, rows: glacierRows, rowsFollow: glacierRowsFollow, board: glacierBoard,
  reads: glacierBoardReads, landings: glacierLandings, plan: glacierPlan, failure: workFailure, ticketFailure: boardFailure,
}

export interface CoreHandle extends DOMImperativeFactory {
  ask(...args: unknown[]): void
  /// A channel's bytes from the runner (base64), or null when it closed.
  wire(...args: unknown[]): void
}

/// What a native action prop returns.
type Act<T = void> = Promise<T>

interface Props {
  ref?: Ref<CoreHandle>
  answer(answer: Answer): Act
  ready(loadMs: number): Act
  failed(why: string): Act
  /// Open channel `id` to the runner; true once open.
  wireOpen(id: number): Act<boolean>
  wireSend(id: number, data: string): Act
  wireClose(id: number): Act
  /// An event of session `link`, as `WebRunner.subscribe` says it.
  event(link: number, json: string): Act
  /// One of tunnel.ts's signaling calls, its body as JSON, and the relay's answer.
  relay(route: string, body: string): Act<{ status: number; body: any }>
  /// Login `login`'s signature over `data` (base64), by the passkey or by the phone's session key.
  passkeySign(login: number, data: string): Act<PasskeySignature>
  sessionSign(login: number, data: string): Act<Signature>
  /// The passkey's signature for removal `removal`, over its `statement` (base64).
  removalSign(removal: number, statement: string): Act<PasskeySignature>
  /// What session `link`'s runner tells a ticket's embedded page.
  page(link: number, heard: Heard): Act
  dom?: DOMProps
}

let loading: Promise<number> | null = null
/// The wasm, instantiated once per page; the time it took (ms).
function load(): Promise<number> {
  return loading ??= (async () => {
    const start = performance.now()
    const text = atob(WASM)
    const bytes = new Uint8Array(text.length)
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
    await init({ module_or_path: bytes.buffer })
    return performance.now() - start
  })()
}

/// One channel: the native socket's bytes, queued for the session's reads.
interface Wire {
  queue: Uint8Array[]
  waiting: ((bytes: Uint8Array | null) => void) | null
  over: boolean
  heardAt: number
}

/// The native side's answer as fc-web takes an assertion; it rejects with the word for why there is none.
const signedOf = (answer: PasskeySignature): Signed => {
  if ('error' in answer) throw new Error(answer.error)
  return { authenticatorData: bufferOf(answer.authenticatorData), clientDataJSON: bufferOf(answer.clientDataJSON), signature: bufferOf(answer.signature) }
}
const bufferOf = (data: string): ArrayBuffer => fromBase64(data).buffer as ArrayBuffer

/// The sessions this page holds, by the id the native side knows each by.
function sessions(props: { current: Props }) {
  const wires = new Map<number, Wire>()
  interface Held { runner: WebRunner; link: PushLink; pages: ReturnType<typeof pageSession>; uploads: Uploads; downloads: Downloads; conn?: RunnerConn; login?: Signed | null }
  const links = new Map<number, Held>()
  /// Connections made, not signed in over yet.
  const tunnels = new Map<number, RunnerConn>()
  let nextWire = 1
  let nextLink = 1
  let nextTunnel = 1

  const spacesOf = async (runner: WebRunner): Promise<Space[]> =>
    (JSON.parse(await runner.workspaces()) as Space[]).map(({ id, name, label }) => ({ id, name, label }))

  /// A session made by `start`, kept as a link, its loss told once.
  const hold = async (start: (onLost: (cause: string) => void) => Promise<WebRunner>, more: () => Partial<Held> = () => ({})) => {
    const id = nextLink++
    let lost = false
    const runner = await start(cause => {
      if (lost) return
      lost = true
      void props.current.event(id, JSON.stringify({ kind: 'lost', cause }))
    })
    const workspaces = await spacesOf(runner)
    const link = runnerLink(runner as unknown as LinkedRunner, PROJECTIONS)
    // Before anything is read, so no change falls between (push.ts's `connect`).
    link.subscribe(json => {
      if (json.includes('"kind":"lost"')) {
        if (lost) return
        lost = true
      }
      void props.current.event(id, json)
    })
    links.set(id, { runner, link, pages: pageSession(runner, heard => void props.current.page(id, heard), PAGE_WORDS, localStorage), uploads: new Uploads(), downloads: new Downloads(), ...more() })
    return { id, runner, workspaces, limits: link.limits?.() ?? null }
  }

  /// A channel shaped as crates/web takes one (local.ts's `openWire`): loopback, so nothing to move.
  const open = async (): Promise<RunnerConn> => {
    const id = nextWire++
    const wire: Wire = { queue: [], waiting: null, over: false, heardAt: Date.now() }
    wires.set(id, wire)
    if (!(await props.current.wireOpen(id))) {
      wires.delete(id)
      throw new Error('core_offline')
    }
    return {
      read() {
        const next = wire.queue.shift()
        if (next) return Promise.resolve(next)
        return wire.over ? Promise.resolve(null) : new Promise(done => (wire.waiting = done))
      },
      write(bytes) {
        if (!wire.over) void props.current.wireSend(id, toBase64(bytes))
      },
      close() {
        if (!wire.over) void props.current.wireClose(id)
      },
      restart: () => (wire.over ? Promise.reject(new Error('closed')) : Promise.resolve()),
      connected: () => !wire.over,
      watch: () => {},
      quietMs: () => Date.now() - wire.heardAt,
      path: async () => 'direct',
    }
  }

  const heard = (id: number, data: string | null): void => {
    const wire = wires.get(id)
    if (!wire) return
    if (data === null) {
      wire.over = true
      wires.delete(id)
      wire.waiting?.(null)
      wire.waiting = null
      return
    }
    wire.heardAt = Date.now()
    const bytes = fromBase64(data)
    if (!wire.waiting) return void wire.queue.push(bytes)
    const take = wire.waiting
    wire.waiting = null
    take(bytes)
  }

  const heldAt = (id: number): Held => {
    const held = links.get(id)
    if (!held) throw new Error('closed')
    return held
  }
  const linkOf = (id: number): PushLink => heldAt(id).link

  const calls: Partial<Record<CoreCall, (arg: string) => Promise<unknown>>> = {
    async linkDial() {
      await load()
      const { id, workspaces, limits } = await hold(async onLost => await connectLocal(await open(), open, onLost, undefined))
      return { link: id, workspaces, limits }
    },
    async linkSpaces(arg) {
      const { link } = JSON.parse(arg) as { link: number }
      return await spacesOf(heldAt(link).runner)
    },
    async tunnelOpen(arg) {
      const { runner, device } = JSON.parse(arg) as { runner: string; device: string }
      const conn = await dial({
        call: (route, body) => props.current.relay(route, JSON.stringify(body)),
        peer: config => new RTCPeerConnection(config),
      }, { runner, device })
      const id = nextTunnel++
      tunnels.set(id, conn)
      return { conn: id }
    },
    async tunnelClose(arg) {
      const { conn } = JSON.parse(arg) as { conn: number }
      tunnels.get(conn)?.close()
      tunnels.delete(conn)
      return null
    },
    async linkLogin(arg) {
      await load()
      const { conn: tunnel, login, hostKey, user, keyA, sessionLine, enrolls } = JSON.parse(arg) as { conn: number; login: number; hostKey: string; user: string; keyA: string; sessionLine?: string; enrolls?: string }
      const conn = tunnels.get(tunnel)
      if (!conn) throw new Error('closed')
      if (!hostKey) throw new Error('host_key_unknown')
      let signed: Signed | null = null
      const passkey = async (challenge: Uint8Array): Promise<Signed> => (signed = signedOf(await props.current.passkeySign(login, toBase64(challenge))))
      const session = async (data: Uint8Array): Promise<ArrayBuffer> => {
        const answer = await props.current.sessionSign(login, toBase64(data))
        if ('error' in answer) throw new Error(answer.error)
        return bufferOf(answer.signature)
      }
      const { id, runner, workspaces, limits } = await hold(
        onLost => unlessLate(passkey, () => conn.connected(), assert => connect(conn, hostKey, user, keyA, assert, onLost, undefined, sessionLine, sessionLine ? session : undefined, enrolls)),
        () => ({ conn, login: signed }),
      )
      tunnels.delete(tunnel)
      // The path went with the app in front, maybe: the native side has it moved (link.ts), and silence mustn't end the
      // session first.
      conn.watch(state => {
        if (!links.has(id)) return
        keep(runner)
        void props.current.event(id, JSON.stringify({ kind: 'path', state }))
      })
      return { link: id, workspaces, limits, takesSessionKeys: runner.takesSessionKeys, takesNoticeKeys: runner.takesNoticeKeys, takesPhoneKeys: runner.takesPhoneKeys }
    },
    async linkEnroll(arg) {
      const { link, line, label, replaces, keyA, hostKey, notifyKey } = JSON.parse(arg) as Record<'line' | 'label' | 'replaces' | 'keyA' | 'hostKey' | 'notifyKey', string> & { link: number }
      const held = links.get(link)
      if (!held?.login) throw new Error('closed')
      // The login's own signature is the only one: the native side's passkey signs nothing but a login.
      const login = held.login
      held.login = null
      return JSON.parse(await held.runner.enrollSessionKey(line, label, replaces, keyA, hostKey, () => Promise.reject(new Error('declined')), login, notifyKey))
    },
    async linkKeep(arg) {
      const { link, fingerprint, proof } = JSON.parse(arg) as { link: number; fingerprint: string; proof: string }
      const held = links.get(link)
      if (!held) throw new Error('closed')
      return JSON.parse(await held.runner.keepSessionKey(fingerprint, proof))
    },
    async linkForget(arg) {
      const { link, fingerprint } = JSON.parse(arg) as { link: number; fingerprint: string }
      const held = links.get(link)
      if (!held) throw new Error('closed')
      const keys = JSON.parse(await held.runner.sessionKeys()) as { clientId: string; fingerprint: string }[]
      const mine = keys.find(key => key.fingerprint === fingerprint)
      if (mine) await held.runner.revokeSessionKey(mine.clientId, fingerprint)
      return null
    },
    async linkDevices(arg) {
      const { link, keyA } = JSON.parse(arg) as { link: number; keyA: string }
      const { runner } = heldAt(link)
      const [devices, keys] = await Promise.all([runner.devices(keyA), runner.sessionKeys()])
      return { devices: JSON.parse(devices), keys: JSON.parse(keys) }
    },
    async linkRevoke(arg) {
      const { link, clientId, fingerprint } = JSON.parse(arg) as { link: number; clientId: string; fingerprint: string }
      await heldAt(link).runner.revokeSessionKey(clientId, fingerprint)
      return null
    },
    async linkRemove(arg) {
      const { link, removal, clientId, keyA, hostKey } = JSON.parse(arg) as { link: number; removal: number; clientId: string; keyA: string; hostKey: string }
      await heldAt(link).runner.removeDevice(clientId, keyA, hostKey, async (_challenge, statement) => signedOf(await props.current.removalSign(removal, toBase64(statement))))
      return null
    },
    ...linkReads(linkOf),
    async linkFollow(arg) {
      const { link, topic, after } = JSON.parse(arg) as { link: number; topic: Topic; after: string }
      return await linkOf(link).follow(topic, after)
    },
    async linkOlder(arg) {
      const { link, topic, before } = JSON.parse(arg) as { link: number; topic: Topic; before: string }
      return await linkOf(link).older(topic, before)
    },
    async linkWrite(arg) {
      const { link, write } = JSON.parse(arg) as { link: number; write: Write }
      await linkOf(link).write(write)
      return null
    },
    async linkPiece(arg) {
      const { link, ...piece } = JSON.parse(arg) as Piece & { link: number }
      heldAt(link).uploads.add(piece)
      return null
    },
    async linkSend(arg) {
      const { link, ...send } = JSON.parse(arg) as Send & { link: number }
      const held = heldAt(link)
      await held.link.write(held.uploads.take(send))
      return null
    },
    async linkFile(arg) {
      const { link, terminal, file } = JSON.parse(arg) as Wanted & { link: number }
      const held = heldAt(link)
      return held.downloads.add(await held.link.file!(terminal, file as RowFile))
    },
    async linkFilePiece(arg) {
      const { link, ...take } = JSON.parse(arg) as Take & { link: number }
      return heldAt(link).downloads.take(take)
    },
    async linkBoxDraft(arg) {
      const { link, terminal } = JSON.parse(arg) as { link: number; terminal: string }
      return await linkOf(link).boxDraft!(terminal)
    },
    async linkRepairs(arg) {
      const { link, at, failed } = JSON.parse(arg) as { link: number; at: LandingAt; failed: boolean }
      return await linkOf(link).repairs!(at, failed)
    },
    async linkRepair(arg) {
      const { link, at, repair, reason } = JSON.parse(arg) as { link: number; at: LandingAt; repair: Repair | null; reason?: string }
      return await linkOf(link).repair!(at, repair, reason)
    },
    async linkCrash(arg) {
      const { link, report } = JSON.parse(arg) as { link: number; report: object }
      const held = links.get(link)
      if (!held) throw new Error('closed')
      return JSON.parse(await held.runner.crashReport(JSON.stringify(report)))
    },
    async linkLook(arg) {
      const { link } = JSON.parse(arg) as { link: number }
      links.get(link)?.runner.look()
      return null
    },
    async linkBack(arg) {
      const { link, lost } = JSON.parse(arg) as { link: number; lost?: boolean }
      const { runner, conn } = heldAt(link)
      await comeBack(runner, conn ?? null, { lost, held: () => void props.current.event(link, '{"kind":"held"}') })
      return null
    },
    async linkAway(arg) {
      const { link } = JSON.parse(arg) as { link: number }
      const held = links.get(link)
      if (held) keep(held.runner, true)
      return null
    },
    async linkClose(arg) {
      const { link, why } = JSON.parse(arg) as { link: number; why?: string }
      const held = links.get(link)
      links.delete(link)
      if (held) {
        held.pages.close()
        held.link.subscribe(undefined as never)
        try { held.runner.free() } catch { /* already gone */ }
        held.conn?.close(why)
      }
      return null
    },
  }
  const page = async (call: PageCall, arg: string): Promise<unknown> => {
    const asked = JSON.parse(arg) as { link: number }
    const held = links.get(asked.link)
    return held ? await held.pages.ask(call, asked as never) : { said: workFailure('closed', '', '') }
  }
  return { heard, run: (call: CoreCall) => call.startsWith('page') ? (arg: string) => page(call as PageCall, arg) : calls[call] }
}

const refused = (say: typeof workFailure) => (e: unknown): string => {
  const { code, what } = faultOf(e) ?? {}
  return say(why(e), code ?? '', what ?? '')
}
const PAGE_WORDS: PageWords = {
  terminal: e => refused(workFailure)(e),
  review: e => refused(reviewFailure)(e),
  approved: raw => reviewApprovalResult(raw),
}

const PURE: Partial<Record<CoreCall, (arg: string) => string>> = {
  glacierWords: () => glacierWords(),
  glacierNeeds: arg => glacierNeeds(arg),
  glacierBoard: arg => glacierBoard(arg),
  glacierBoardWords: () => glacierBoardWords(),
  glacierLandings: arg => glacierLandings(arg),
  glacierLandingsWords: () => glacierLandingsWords(),
  glacierPlan: arg => glacierPlan(arg),
  glacierPlanWords: () => glacierPlanWords(),
  glacierTicketWords: () => glacierTicketWords(),
  sessionKeyNames: arg => {
    const { keys, now, offset } = JSON.parse(arg) as { keys: unknown[]; now: number; offset: number }
    return sessionKeyNames(JSON.stringify(keys), now, offset)
  },
  terminalRules: () => JSON.stringify(readRules({ inputChange: terminalInputChange, keyAction: terminalKeyAction }, name => workFailure(name, '', ''))),
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))
/// A runner's refusal, beside its word: what the page words it by (crates/web js.rs `web_failure`).
function faultOf(e: unknown): Fault | undefined {
  if (!e || typeof e !== 'object') return undefined
  const { code, what, detail } = e as Record<string, unknown>
  const fault: Fault = {}
  if (typeof code === 'string') fault.code = code
  if (typeof what === 'string') fault.what = what
  if (typeof detail === 'string') fault.detail = detail
  return Object.keys(fault).length ? fault : undefined
}

export default function GlacierCore(props: Props) {
  const { answer, ready, failed } = props
  const latest = useRef(props)
  latest.current = props
  const held = useRef<ReturnType<typeof sessions> | null>(null)
  held.current ??= sessions(latest)
  const { heard, run: callOf } = held.current
  useDOMImperativeHandle(props.ref as Ref<CoreHandle>, () => ({
    ask(...args: unknown[]) {
      const [id, call, arg] = args as [number, CoreCall, string]
      void load().then(async () => {
        const start = performance.now()
        const pure = PURE[call]
        if (pure) {
          try {
            const out = pure(arg)
            void answer({ id, out, computeMs: performance.now() - start })
          } catch (e) {
            void answer({ id, error: String(e), computeMs: performance.now() - start })
          }
          return
        }
        // A runner's call: most of its time is the runner's, so none of it is counted as the wasm's.
        const run = callOf(call)
        if (!run) return void answer({ id, error: `not a core call: ${call}`, computeMs: 0 })
        try {
          void answer({ id, out: JSON.stringify(await run(arg)), computeMs: 0 })
        } catch (e) {
          void answer({ id, error: why(e), fault: faultOf(e), computeMs: 0 })
        }
      })
    },
    wire(...args: unknown[]) {
      const [id, data] = args as [number, string | null]
      heard(id, data)
    },
  }), [answer, heard, callOf])
  useEffect(() => {
    load().then(ms => { void ready(ms) }, e => { void failed(`the core didn't load: ${String(e)}`) })
  }, [ready, failed])
  return null
}
