/// A runner telling its owner that it let in a new key (ov-1948, the ov-1927
/// security review's S-1).
///
/// Whoever deploys the web page can have it ask the passkey for a key of its
/// own choosing. The runner now asks the person to verify each time, but a
/// page words that prompt as it likes. What makes the key visible is this:
/// every new device line and every browser session key on a runner is told to
/// the owner's browsers and iPhones (ov-2130), as `directory/notices.ts` tells
/// them of each new device on the account.
///
///     POST /v1/notify/key
///     authorization: Bearer <the runner's daemon token>
///     { "kind": "device" | "session_key",
///       "event": "<this notice's id: [A-Za-z0-9:._-], 1-128 chars>",
///       "sealed": <optional: as on `/v1/notify`> }
///
///     200 {"ok":true}
///     400 {"error":"kind" | "event" | "body"}
///     401 {"error":"unauthorized"}
///     500 {"error":"relay misconfigured", ...}  as `/v1/notify`
///
/// - **To the account that paired the runner**, everything subscribed on it:
///   only the owner can tell their key from one a page added. The token names
///   no other account, so it can reach no other.
/// - **The words are the relay's** (`WAKES`), and name nothing. Which runner is
///   in `sealed`, which only the owner's devices open. A label the new device
///   gave itself is in neither: an older runner sends one, and the id of the
///   runner, and neither is read (ov-2105). Devices shows the label.
/// - **Each is kept and shown** (`each`): a second new key doesn't replace the
///   notice of the first.
/// - **No throttle of its own.** A stolen daemon token gets only fixed
///   words out of it, as out of `/v1/notify`, and whatever it can seal to keys
///   it knows. The runner sends one per device and kind a minute
///   (`push::key_notice`).

import { json, requireDaemon, type Env } from './index'
import { wakeAccount } from './app-push'
import { NOTICE_BODY_MAX, readLimited } from './heartbeat-body'
import { topicMismatch } from './push'
import { type Wake, sealedOf } from './web-push'

const KINDS: Record<string, Wake> = { device: 'device_added', session_key: 'session_key_added' }
const EVENT = /^[A-Za-z0-9:._-]{1,128}$/

export async function notifyKey(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const daemon = await requireDaemon(request, env)
  if (daemon instanceof Response) return daemon

  const text = await readLimited(request, NOTICE_BODY_MAX)
  if (text === null) return json({ error: 'body' }, 400)
  let body: Record<string, unknown>
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return json({ error: 'body' }, 400)
    body = parsed as Record<string, unknown>
  } catch {
    return json({ error: 'body' }, 400)
  }
  if (typeof body.kind !== 'string' || !Object.hasOwn(KINDS, body.kind)) return json({ error: 'kind' }, 400)
  if (typeof body.event !== 'string' || !EVENT.test(body.event)) return json({ error: 'event' }, 400)

  const misconfigured = topicMismatch(env)
  if (misconfigured) {
    console.error(`relay misconfigured: ${misconfigured}`)
    return json({ error: 'relay misconfigured', detail: misconfigured }, 500)
  }

  const sending = wakeAccount(env, daemon.account_id, KINDS[body.kind], sealedOf(body.sealed), daemon.id).catch(() => null)
  if (ctx) ctx.waitUntil(sending)
  else await sending
  return json({ ok: true })
}
