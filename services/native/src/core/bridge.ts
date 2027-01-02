/// The core over the DOM bridge (ov-1963, ov-1945's plan item 3): the native
/// side of the calls to fc-web that the hidden DOM component (dom/GlacierCore)
/// answers. Hermes has no WebAssembly, so until the core is native (uniffi,
/// plan item 5) a pure function of crates/client runs in a WebView.
///
/// An Expo DOM component's imperative handle is fire-and-forget (the native
/// side injects `window._domRefProxy.ask(...)` and gets nothing back), so each
/// call carries an id and comes back through the component's `answer` prop, a
/// native action. Calls made before the core is up wait for it.
///
/// No imports: the Node tests load this file as it is.

/// The core's functions the native screens call, by their fc-web names, and
/// the runner connection's (ov-1964, runner/link.ts): `linkDial` opens a
/// session in the hidden component, `linkSpaces` reads its workspaces again
/// (ov-2243), `linkBack` has one answer again after the app was away or the
/// path went (ov-2365, ov-2382, runner/back.ts) and `linkAway` keeps it until
/// then, the others are its `PushLink`'s calls. A
/// runner somewhere else (ov-2022, runner/remote.ts) is dialed in two:
/// `tunnelOpen` makes the WebRTC connection and `linkLogin` signs in over it.
/// `linkEnroll` then enrolls the phone's session key, `linkKeep` has it last
/// (ov-2167) and `linkForget` takes it off. `linkDevices` lists who can reach
/// the runner, and `linkRevoke` and `linkRemove` end a key and a device
/// (ov-2206, runner/devices.ts). `linkPiece` and `linkSend`
/// are a message with files (ov-2112, runner/uploads.ts), `linkFile` and
/// `linkFilePiece` a thread's file (ov-2205, runner/downloads.ts), `linkBoxDraft`
/// the words left in an agent's own box (ov-2235). `page*` are what a
/// ticket's embedded pages ask the runner (ov-2072, runner/pages.ts).
/// `linkCrash` sends one of the phone's own crash reports (ov-2103, faults/send.ts).
export const CORE_CALLS = [
  'glacierWords', 'glacierNeeds', 'glacierBoard', 'glacierBoardWords', 'glacierLandings', 'glacierLandingsWords', 'glacierPlan', 'glacierPlanWords', 'glacierTicketWords', 'terminalRules', 'sessionKeyNames',
  'linkDial', 'linkSpaces', 'linkRead', 'linkMoves', 'linkFollow', 'linkOlder', 'linkWrite', 'linkPiece', 'linkSend', 'linkFile', 'linkFilePiece', 'linkBoxDraft', 'linkRepairs', 'linkRepair', 'linkClose', 'linkLook', 'linkBack', 'linkAway', 'tunnelOpen', 'tunnelClose', 'linkLogin', 'linkEnroll', 'linkKeep', 'linkForget', 'linkDevices', 'linkRevoke', 'linkRemove', 'linkCrash',
  'pageTerminals', 'pageAttach', 'pageWrite', 'pageResize', 'pageDetach', 'pageWriter', 'pageLeave', 'pageReview', 'pageApprove',
] as const
export type CoreCall = (typeof CORE_CALLS)[number]

/// How long a call may go unanswered (ms), where it isn't the default. A dial
/// waits on sign-in, and a login or a removal on the passkey's sheet, which has two minutes
/// (webauthn.ts); a follow is held by the runner while nothing changes
/// (glacier-link.ts's FOLLOW_WAIT_MS, 20 s). A message with files uploads up to
/// 100 MB first, on a phone's network; a lost connection still refuses it at once.
/// A file of up to 32 MB comes back the same way.
const TIMEOUTS: Partial<Record<CoreCall, number>> = { linkDial: 60_000, linkSpaces: 30_000, linkBack: 80_000, tunnelOpen: 60_000, linkLogin: 150_000, linkEnroll: 30_000, linkKeep: 30_000, linkForget: 30_000, linkDevices: 30_000, linkRevoke: 30_000, linkRemove: 150_000, linkFollow: 45_000, linkRead: 30_000, linkOlder: 30_000, linkWrite: 30_000, linkSend: 600_000, linkFile: 300_000, linkBoxDraft: 30_000, linkRepairs: 30_000, linkRepair: 30_000, linkCrash: 30_000, pageReview: 60_000, pageApprove: 60_000 }

/// What the hidden component answers: the function's JSON text, or why it
/// couldn't, and how long the wasm took in the WebView (ms).
export interface Answer {
  id: number
  out?: string
  error?: string
  /// What a runner's refusal carries beside its word (fc-web's `web_failure`): its code and `what`, which the core's
  /// sentences are looked up by, and the session's own detail. The rejected Error carries them as the web's does.
  fault?: Fault
  computeMs: number
}

export interface Fault {
  code?: string
  what?: string
  detail?: string
}

/// One call's cost: `roundMs` from the native call to its answer, `computeMs`
/// the part spent in the wasm, `bridgeMs` the rest (both crossings of the
/// bridge, JSON and injectJavaScript, and the WebView's queue).
export interface Cost {
  call: CoreCall
  roundMs: number
  computeMs: number
  bridgeMs: number
  inBytes: number
  outBytes: number
}

/// The native side's view of the core: `words()` and the rest, each a promise
/// of the function's JSON text.
export interface Core {
  words(): Promise<string>
  needs(list: string): Promise<string>
  board(request: string): Promise<string>
  boardWords(): Promise<string>
  landings(request: string): Promise<string>
  landingsWords(): Promise<string>
}

export interface Bridge extends Core {
  call(call: CoreCall, arg?: string): Promise<string>
  /// The component's `answer` prop.
  answer(answer: Answer): void
  /// The component's `ready` prop: the wasm is instantiated, in `loadMs`.
  ready(loadMs: number): void
  /// The component went away (or failed to load): every call waiting is refused.
  fail(why: string): void
  readonly loadMs: number | null
  /// Every finished call's cost, oldest first (the newest `keep`).
  readonly costs: readonly Cost[]
}

/// `send` hands one call to the component (its imperative handle's `ask`).
/// `now` is the clock the cost is read on; `timeoutMs` refuses a call the
/// component never answers.
export function makeBridge(send: (id: number, call: CoreCall, arg: string) => void, options: { now?: () => number; timeoutMs?: number; keep?: number } = {}): Bridge {
  const now = options.now ?? (() => performance.now())
  const timeoutMs = options.timeoutMs ?? 15_000
  const keep = options.keep ?? 1_000
  type Waiting = { call: CoreCall; arg: string; at: number; resolve(out: string): void; reject(error: Error): void; timer?: ReturnType<typeof setTimeout> }
  const waiting = new Map<number, Waiting>()
  let queued: number[] = []
  let next = 1
  let loadMs: number | null = null
  let failed: string | null = null
  const costs: Cost[] = []

  const dispatch = (id: number): void => {
    const w = waiting.get(id)
    if (!w) return
    w.at = now()
    const wait = options.timeoutMs ?? TIMEOUTS[w.call] ?? timeoutMs
    w.timer = setTimeout(() => {
      waiting.delete(id)
      w.reject(new Error(`the core didn't answer ${w.call} in ${wait} ms`))
    }, wait)
    send(id, w.call, w.arg)
  }

  const bridge: Bridge = {
    call(call, arg = '') {
      if (!(CORE_CALLS as readonly string[]).includes(call)) return Promise.reject(new Error(`not a core call: ${call}`))
      if (failed !== null) return Promise.reject(new Error(failed))
      const id = next++
      return new Promise<string>((resolve, reject) => {
        waiting.set(id, { call, arg, at: 0, resolve, reject })
        if (loadMs === null) queued.push(id)
        else dispatch(id)
      })
    },
    answer(answer) {
      const w = waiting.get(answer.id)
      if (!w) return
      waiting.delete(answer.id)
      clearTimeout(w.timer)
      if (answer.error !== undefined || answer.out === undefined) return w.reject(Object.assign(new Error(answer.error ?? `${w.call} answered nothing`), answer.fault))
      const roundMs = now() - w.at
      const computeMs = Math.min(answer.computeMs, roundMs)
      costs.push({ call: w.call, roundMs, computeMs, bridgeMs: roundMs - computeMs, inBytes: w.arg.length, outBytes: answer.out.length })
      if (costs.length > keep) costs.splice(0, costs.length - keep)
      w.resolve(answer.out)
    },
    ready(ms) {
      if (loadMs !== null) return
      loadMs = ms
      const ids = queued
      queued = []
      ids.forEach(dispatch)
    },
    fail(why) {
      failed = why
      queued = []
      for (const [id, w] of waiting) {
        waiting.delete(id)
        clearTimeout(w.timer)
        w.reject(new Error(why))
      }
    },
    get loadMs() { return loadMs },
    get costs() { return costs },
    words: () => bridge.call('glacierWords'),
    needs: list => bridge.call('glacierNeeds', list),
    board: request => bridge.call('glacierBoard', request),
    boardWords: () => bridge.call('glacierBoardWords'),
    landings: request => bridge.call('glacierLandings', request),
    landingsWords: () => bridge.call('glacierLandingsWords'),
  }
  return bridge
}

/// The median and 95th percentile of each part of `costs`, per call, in ms.
export interface Summary {
  call: CoreCall
  n: number
  inBytes: number
  outBytes: number
  roundMs: { p50: number; p95: number }
  computeMs: { p50: number; p95: number }
  bridgeMs: { p50: number; p95: number }
}

export function summarize(costs: readonly Cost[]): Summary[] {
  const at = (sorted: number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]
  const spread = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b)
    return { p50: round(at(sorted, 0.5)), p95: round(at(sorted, 0.95)) }
  }
  const out: Summary[] = []
  for (const call of CORE_CALLS) {
    const mine = costs.filter(c => c.call === call)
    if (!mine.length) continue
    out.push({
      call, n: mine.length, inBytes: mine[mine.length - 1].inBytes, outBytes: mine[mine.length - 1].outBytes,
      roundMs: spread(mine.map(c => c.roundMs)), computeMs: spread(mine.map(c => c.computeMs)), bridgeMs: spread(mine.map(c => c.bridgeMs)),
    })
  }
  return out
}

const round = (ms: number): number => Math.round(ms * 100) / 100
