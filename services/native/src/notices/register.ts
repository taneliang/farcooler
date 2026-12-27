/// Telling the relay where Apple reaches this iPhone (ov-2075): the device
/// token, which of Apple's two services made it, and the fingerprints of the
/// session keys whose notices this phone can open (account/phone.ts). The relay
/// (services/relay src/app-push.ts) keeps those and is given no key.
///
/// It is told at each launch, when the app comes back to the front, and
/// whenever the keys change; the same thing is sent once a day at most, so a row
/// the relay lost comes back with the app still running (ov-2150). One telling at a
/// time, and the last asked for is the one that stands. A token Apple gives by
/// itself is told as it came (`heard`), and never asked for again.
///
/// No React Native here: the Node tests run this.

import type { Answer } from '../account/relay'

export type Environment = 'development' | 'production'

/// Which of Apple's services made a real iPhone's token. Only a build put on by
/// Xcode says `development`; one with no profile came from Apple, so `production`.
const serviceOf = async (profile: PushDeps['profile']): Promise<Environment> =>
  (await profile().catch(() => null)) === 'development' ? 'development' : 'production'

export interface PushDeps {
  /// Whether iOS lets the app notify. `ask`: show its prompt, if it hasn't been.
  permission(ask: boolean): Promise<'granted' | 'denied' | 'undetermined'>
  /// Asks Apple. iOS announces the answer to every token listener too, even when
  /// it is the token it was, so nothing a listener calls may ask.
  token(): Promise<string>
  /// Whether this is a Simulator, which Apple can't reach.
  simulator: boolean
  /// The `aps-environment` of the provisioning profile inside the app. Null, or
  /// a failure, means there is no profile to read, and says nothing of a
  /// Simulator: Apple takes the file out of every TestFlight and App Store build.
  profile(): Promise<string | null>
  /// Apple drops the token: what is still sent to it reaches nothing.
  unregister(): Promise<void>
  call(route: string, body: unknown): Promise<Answer>
  /// This install's secret (account/relay.ts `installSecret`).
  secret(): string
  now(): number
}

const DAY = 24 * 60 * 60 * 1000

/// How notifications stand on this phone. `ask`: iOS hasn't asked the person yet.
/// `unavailable`: the relay has no Apple key. `none`: there is nothing to set up here.
export type Standing = 'unknown' | 'ask' | 'denied' | 'on' | 'unavailable' | 'failed' | 'none'

/// Who is signed in, and what it can open. `account` is one object per sign-in (account/relay.ts).
export interface Holder {
  account: { id: string }
  noticeKeys: string[]
}

export class PushRegistration {
  standing: Standing = 'unknown'
  /// What the relay took last, and the sign-in it was told under. A sign-in can
  /// end with no `leave`, as when every session is signed out elsewhere: the relay
  /// has dropped this phone by then, so the next one tells it again, even for
  /// the same account and keys.
  private told: { account: Holder['account']; said: string; at: number } | null = null
  /// The token last had from Apple.
  private last: string | null = null
  /// Counts sign-outs, so a telling one overtook changes nothing.
  private left = 0
  private queue: Promise<unknown> = Promise.resolve()
  private readonly listeners = new Set<() => void>()

  constructor(private readonly deps: PushDeps, private readonly holder: () => Holder | null) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  private stand(now: Standing): void {
    if (this.standing === now) return
    this.standing = now
    for (const listener of [...this.listeners]) listener()
  }

  /// Tell the relay how things stand now. `ask` is the person's press.
  tell(ask = false): Promise<void> {
    return this.next(ask, null)
  }

  /// iOS announced `token`: one that changed while the app runs, or only the
  /// answer to `deps.token()`, which the telling that asked has already dealt with.
  heard(token: string): Promise<void> {
    return this.next(false, token.toLowerCase())
  }

  private next(ask: boolean, given: string | null): Promise<void> {
    const next = this.queue.then(async () => {
      if (given !== null && given === this.last) return
      const { left } = this
      const now = await this.telling(ask, given).catch((): Standing => 'failed')
      if (left === this.left) this.stand(now)
    })
    this.queue = next
    return next
  }

  private async telling(ask: boolean, given: string | null): Promise<Standing> {
    const { left } = this
    if (!this.holder()) return 'unknown'
    if (this.deps.simulator) return 'none'
    const environment = await serviceOf(this.deps.profile)
    const allowed = await this.deps.permission(ask)
    if (allowed !== 'granted') return allowed === 'denied' ? 'denied' : 'ask'
    const token = given ?? (await this.deps.token()).toLowerCase()
    // As it is once all that has answered: a sign-out in the meantime has the last word.
    const holder = this.holder()
    if (!holder || left !== this.left) return 'unknown'
    this.last = token
    const body = { token, environment, keys: holder.noticeKeys.slice(0, 16), installSecret: this.deps.secret() }
    const said = JSON.stringify(body)
    const { told } = this
    const at = this.deps.now()
    // A clock set back reads as old.
    if (told?.account === holder.account && told.said === said && at >= told.at && at - told.at <= DAY) return 'on'
    const { status } = await this.deps.call('account/apns/add', body)
    if (status !== 200) return status === 503 ? 'unavailable' : 'failed'
    if (left === this.left) this.told = { account: holder.account, said, at }
    return 'on'
  }

  /// The person is signing out: this phone's token, for the relay to forget
  /// with the session, while Apple is told to drop it.
  leave(): string | null {
    const { last } = this
    this.told = this.last = null
    this.left += 1
    this.stand('unknown')
    void this.deps.unregister().catch(() => {})
    return last
  }
}
