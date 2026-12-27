/// The email to an account's owner when a runner is connected to it (ov-1611).
/// A phished connect puts an attacker's runner in the account, and an email
/// reaches the owner with push off or the phone away.
///
/// **Every word is the relay's.** The runner chose its name, and a name can
/// carry a link or a false warning that would arrive under Far Cooler's own
/// address, so the email never has it. The runner is named by the fingerprint
/// the relay computed from its key (what `ssh-keygen -lf` prints), and the link
/// opens the account's runners with that one marked, where its name shows.
///
/// Sent by Cloudflare Email Sending, through the `EMAIL` binding, to the
/// sign-in's verified email only: an address nobody checked may be a
/// stranger's. Nothing here fails a connect.

import { type Env } from './index'

export const EMAIL_FROM = { email: 'notices@farcooler.com', name: 'Far Cooler' }

export interface ConnectedRunner {
  /// `runners.id`.
  id: string
  /// `runners.runner_key_fingerprint`.
  fingerprint: string
}

/// The web app for this relay's channel, or null for a channel with none.
export function webOrigin(env: Env): string | null {
  switch (env.CHANNEL) {
    case 'stable':
      return 'https://app.farcooler.com'
    case 'canary':
      return 'https://app.canary.farcooler.com'
    default:
      return null
  }
}

/// `Dec 27, 2026 at 14:05 UTC`. The account's time zone isn't known here.
function when(at: number): string {
  const d = new Date(at)
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]
  const two = (n: number) => String(n).padStart(2, '0')
  return `${month} ${d.getUTCDate()}, ${d.getUTCFullYear()} at ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`
}

/// `place` is `placeOf`'s: what Cloudflare reports, never the runner's words.
export function connectEmail(env: Env, runner: ConnectedRunner, place: string | null, at: number): { subject: string; text: string } {
  const origin = webOrigin(env)
  const remove = origin
    ? `If that wasn’t you, remove it now:\n${origin}/account/${runner.id}`
    : 'If that wasn’t you, open Far Cooler and remove it now.'
  return {
    subject: 'A runner was connected to your Far Cooler account',
    text: [
      'A runner was connected to your Far Cooler account.',
      '',
      `Runner key: ${runner.fingerprint}`,
      `When: ${when(at)}`,
      `Where: ${place ?? 'unknown'}`,
      '',
      remove,
      '',
    ].join('\n'),
  }
}

/// Send it. Logs why when nothing was sent, without the address.
export async function emailConnected(env: Env, account: string, runner: ConnectedRunner, place: string | null): Promise<void> {
  const at = Date.now()
  try {
    if (!env.EMAIL) return console.error('connect email not sent: no EMAIL binding')
    const who = await env.DB.prepare(`SELECT verified_email FROM accounts WHERE id = ?`).bind(account).first<{ verified_email: string | null }>()
    if (!who?.verified_email) return console.warn('connect email not sent: no verified email')
    await env.EMAIL.send({ from: EMAIL_FROM, to: who.verified_email, ...connectEmail(env, runner, place, at) })
  } catch (error) {
    // The code only (`E_SENDER_NOT_VERIFIED` and such): a message may quote the address.
    console.error('connect email failed', (error as { code?: unknown }).code ?? 'unknown')
  }
}
