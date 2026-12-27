/// The ICE servers a WebRTC session is handed (ov-1534): Cloudflare's STUN
/// always, and Cloudflare TURN credentials minted for that one session when
/// this relay holds a TURN key.
///
/// **The key never leaves this file's one request.** `TURN_KEY_API_TOKEN` is a
/// worker secret the orchestrator sets; it goes in the Authorization header of
/// the call to Cloudflare's credential endpoint and nowhere else: not into a
/// reply, not into a message to a runner, not into a log line. What a browser
/// and a runner get is the short-lived username and credential that call
/// returns, which expire after `TURN_TTL_S`. Cloudflare checks expiry after
/// the fact: a new allocation with an expired credential can succeed briefly
/// before Cloudflare closes it, unbilled (ov-1603, reports/ov-1603).
///
/// **Without the key, STUN only, and said so.** A relay with no key (a
/// self-hoster, or a channel the orchestrator hasn't keyed yet) still lets two
/// peers find each other's public addresses, so direct paths work; a session
/// that needs a relay fails. The `ice_servers` message carries `stun_only`
/// with why, so the page can tell a person their network needs what this relay
/// can't give, rather than timing out without a word. The relay logs the
/// same, without any value.

import type { Env } from './index'

/// How long minted TURN credentials work: an hour.
///
/// Short on purpose, against Cloudflare's 24-hour default: a credential lifted
/// from a page or a runner's memory relays someone else's traffic on our bill
/// for at most this long. An hour rather than minutes because a TURN
/// allocation refreshes with the same credential, and a relayed SSH session
/// should not drop at the ten-minute mark; one that outlives the hour opens a
/// new signaling session and restarts ICE with fresh credentials.
export const TURN_TTL_S = 3600

/// Cloudflare's STUN, keyless and free, on its primary and alternate ports.
/// Not 53: browsers block it, so a URL there only times out (Cloudflare's
/// docs; this list named 53 until ov-1558).
export const STUN_URLS = ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:443'] as const

/// Cloudflare's credential endpoint. The key id is a var; it is not a secret.
///
/// `generate-ice-servers`, not `generate`: on Dec 1, 2026 `generate` listed
/// TURN on 3478 and TLS on 5349 only, and this one adds UDP on 443, TCP on 80
/// and TLS on 443 (ov-1558). A network that lets out nothing but 443 is the
/// case TURN over TLS is for.
export function turnEndpoint(keyId: string): string {
  return `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`
}

/// Whether an ICE URL is on port 53, which browsers won't use.
const onPort53 = (url: string) => /^[a-z]+:(?:\[[^\]]*\]|[^:?]*):53(?:\?|$)/i.test(url)

/// Why a session got STUN only: this relay holds no TURN key, or Cloudflare
/// refused or failed to mint.
export type StunOnly = 'no_key' | 'refused'

/// The `ice_servers` message of the signaling contract, less its `session`.
export interface IceServers {
  urls: string[]
  username?: string
  credential?: string
  ttl: number
  stun_only?: StunOnly
}

const ICE_URL = /^(stun|stuns|turn|turns):[^\s]{1,250}$/

function stunOnly(why: StunOnly): IceServers {
  return { urls: [...STUN_URLS], ttl: TURN_TTL_S, stun_only: why }
}

/// The servers for one new session: freshly minted TURN credentials, or STUN
/// only (`stun_only` says why). Never throws for Cloudflare's sake: a failed
/// mint is a session without a relay, not a session refused.
export async function iceServers(env: Env): Promise<IceServers> {
  const keyId = env.TURN_KEY_ID
  const token = env.TURN_KEY_API_TOKEN
  if (!keyId || !token) {
    console.warn('rtc: no TURN key on this relay; handing out STUN only')
    return stunOnly('no_key')
  }

  let response: Response
  try {
    response = await fetch(turnEndpoint(keyId), {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl: TURN_TTL_S }),
    })
  } catch {
    // Not the error: a fetch failure can quote the request it was making.
    console.error('rtc: TURN credentials unreachable; handing out STUN only')
    return stunOnly('refused')
  }
  if (!response.ok) {
    // The status only. Cloudflare's error body is not ours to repeat, and
    // could echo what it was sent.
    console.error(`rtc: TURN credentials refused (${response.status}); handing out STUN only`)
    return stunOnly('refused')
  }

  const minted = await credentialsOf(response)
  if (!minted) {
    console.error('rtc: TURN credentials unreadable; handing out STUN only')
    return stunOnly('refused')
  }
  // Cloudflare's own list carries its STUN too; ours go first either way, so
  // a page that only reads the first URL still finds a server.
  const urls = [...new Set([...STUN_URLS, ...minted.urls])].filter(u => !onPort53(u))
  return { urls, username: minted.username, credential: minted.credential, ttl: TURN_TTL_S }
}

/// `{iceServers: [{urls}, {urls, username, credential}]}`, as
/// generate-ice-servers answers (or the one object `generate` answers with),
/// with only addresses an ICE agent would take kept. The credential is the
/// one entry's that carries it; the URLs are every entry's.
async function credentialsOf(response: Response): Promise<{ urls: string[]; username: string; credential: string } | null> {
  let body: unknown
  try {
    body = await response.json()
  } catch {
    return null
  }
  const servers = (body as { iceServers?: unknown } | null)?.iceServers
  const entries = (Array.isArray(servers) ? servers : [servers]).filter((e): e is Record<string, unknown> => !!e && typeof e === 'object' && !Array.isArray(e))
  if (!entries.length) return null
  const list = entries
    .flatMap(({ urls }) => (typeof urls === 'string' ? [urls] : Array.isArray(urls) ? urls : []))
    .filter((u): u is string => typeof u === 'string' && ICE_URL.test(u))
  if (!list.some(u => u.startsWith('turn'))) return null
  const keyed = entries.filter(e => e.username !== undefined || e.credential !== undefined)
  if (keyed.length !== 1) return null
  const { username, credential } = keyed[0]
  if (typeof username !== 'string' || !username || username.length > 512) return null
  if (typeof credential !== 'string' || !credential || credential.length > 512) return null
  return { urls: list, username, credential }
}
