/// The Use Passkey screen's rule (ov-767 fix round 1): one answer, then
/// nothing.
///
/// The screen appears when the browser refused to prompt (Safari, once the
/// dial and the handshake outlasted the Connect click) or the person dismissed
/// the prompt. The SSH connection waits on it, and the runner's sshd drops a
/// login that hasn't authenticated after LoginGraceTime: 120 s by default, and
/// as little as its owner set. The screen ends, as declined, on Cancel or after
/// `USE_PASSKEY_WINDOW_MS`, inside the default; and once it has ended, a late
/// click asks nothing of the passkey.
///
/// **A login can end before the passkey answers** (ov-1900): the passkey signs
/// that login's own data, so it can't be asked earlier, and what it signed is
/// worth nothing on another. Unlocking a passkey manager on a phone can take
/// longer than a short LoginGraceTime. Such a sign-in fails as `LATE`, and the
/// page dials again and asks again, up to `LATE_RETRIES` times (runner-dial.ts,
/// reconnect.ts): the passkey is unlocked by then, and answers in time.

/// The word for a sign-in whose login ended before its passkey answered.
export const LATE = 'passkey_late'
export const LATE_RETRIES = 2
export const isLate = (e: unknown) => (e as Error).message === LATE

/// Run `signIn` with `assert`, failing as `LATE` when the passkey answered, or
/// `assert` said so itself, and the login was no longer `alive`. What SSH makes
/// of that depends on when it noticed: `closed`, or the refusal of a key.
export async function unlessLate<T, S>(assert: (challenge: Uint8Array) => Promise<S>, alive: () => boolean, signIn: (assert: (challenge: Uint8Array) => Promise<S>) => Promise<T>): Promise<T> {
  let answered = false
  let late = false
  try {
    return await signIn(async challenge => {
      try {
        const signed = await assert(challenge)
        answered = true
        return signed
      } catch (e) {
        late = isLate(e)
        throw e
      }
    })
  } catch (e) {
    throw late || (answered && !alive()) ? new Error(LATE) : e
  }
}

/// How long Use Passkey waits for a click: half of sshd's default
/// LoginGraceTime, leaving the other half for the dial and the handshake that
/// came before it.
export const USE_PASSKEY_WINDOW_MS = 60_000

export interface Timers {
  set(run: () => void, ms: number): unknown
  clear(handle: unknown): void
}

const browserTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/// Show the screen through `show(use, cancel)`, and answer `sign()`'s result
/// once Use Passkey is clicked. Rejects with `declined` on Cancel or when the
/// window closes. `sign` is called at most once, and only from `use`, so it
/// runs inside the click (what Safari requires of a passkey prompt).
export function askToUsePasskey<T>(
  show: (use: () => void, cancel: () => void) => void,
  sign: () => Promise<T>,
  windowMs = USE_PASSKEY_WINDOW_MS,
  timers: Timers = browserTimers,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let open = true
    const close = (): boolean => {
      if (!open) return false
      open = false
      timers.clear(timer)
      return true
    }
    const timer = timers.set(() => {
      if (close()) reject(new Error('declined'))
    }, windowMs)
    show(
      () => {
        if (close()) sign().then(resolve, reject)
      },
      () => {
        if (close()) reject(new Error('declined'))
      },
    )
  })
}
