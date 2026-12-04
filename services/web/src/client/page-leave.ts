/// How a page that goes away lets its links go, so each runner sees the link
/// end then, whatever its age (ov-1623).
///
/// The relay's `end` reaches the runner only while the link's signaling
/// session lives (services/relay/src/signal.ts: 5 min after its last message,
/// 10 at most), and a browser tearing down an unloading page's peer
/// connection sends no goodbye: the runner waits out ICE's 30 s consent check
/// and logs reason=failed. So the page closes each peer connection itself
/// (an SCTP stream reset and a DTLS close_notify, which the runner's door
/// logs as `closed` or `peer_closed`), but only after the wasm client's
/// `link.ending` has gone out over it.
///
/// That word is written by the wasm client's tasks, which run as microtasks.
/// A page being unloaded runs no task after `pagehide`, only the microtasks
/// that follow each listener, and runs a page's listeners in the order they
/// were added. So there is one listener, and it runs in two rounds: first each
/// link queues its word (`links`), then each dialed connection starts its
/// close (`tunnels`), which waits `LEAVE_HOPS` microtasks for the word to
/// reach the data channel.

/// Microtasks a leaving page lets the wasm client's last word take to reach
/// the data channel before the connection closes. Each await in its path is
/// one; the path from `ending` to `channel.send` is well under a dozen.
export const LEAVE_HOPS = 64

/// Call `f` after `hops` microtasks: after anything queued before, and the
/// microtasks those queue in turn, up to that depth. Never a task: a page
/// being unloaded runs no more of those.
export function afterMicrotasks(f: () => void, hops = LEAVE_HOPS): void {
  let chain = Promise.resolve()
  for (let i = 0; i < hops; i++) chain = chain.then(() => {})
  void chain.then(f)
}

type Listener = (persisted: boolean) => void

/// The page's one `pagehide` listener, in its two rounds.
export interface PageLeave {
  /// A reconnector's `leave`: run first, so its word is queued before any
  /// connection starts closing. Answers a function that stops listening.
  links(listener: Listener): () => void
  /// A dialed connection's own: run second. Answers a function that stops
  /// listening.
  tunnels(listener: Listener): () => void
}

export function pageLeave(target: Pick<EventTarget, 'addEventListener'>): PageLeave {
  const first = new Set<Listener>()
  const second = new Set<Listener>()
  target.addEventListener('pagehide', e => {
    const persisted = (e as PageTransitionEvent).persisted
    for (const l of [...first]) l(persisted)
    for (const l of [...second]) l(persisted)
  })
  const add = (set: Set<Listener>) => (listener: Listener) => {
    set.add(listener)
    return () => void set.delete(listener)
  }
  return { links: add(first), tunnels: add(second) }
}
