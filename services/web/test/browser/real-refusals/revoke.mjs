// A device key the runner doesn't trust, refused by the runner itself.
//
// Dropped in when the holder starts, so one sitting does everything:
//
// 1. **Waits for the owner's sign-in and join.** It polls `client list` until
//    a device appears that `DIR/baseline.json` (taken before the sitting)
//    doesn't have *and* whose fingerprint is this window's own key: the
//    passkey the page stored, made by this holder's virtual authenticator (the
//    credential ids must match), as `client list` fingerprints it. Any other
//    new device, say a phone the owner adds meanwhile, is logged as
//    `revoke.ignored` and never offered for revoking.
// 2. **Connects**, then shows the owner, in the scratch window, the two
//    `farcooler-canary client revoke` lines to paste into Terminal.app (agents
//    are refused there). The first is the new scratch id, and the second is
//    the dead one from the first sitting. Never an id in the baseline but
//    that one.
// 3. **Records two refusals that only the runner can log:**
//    - The live session. The revoke closes the key's sessions, and the door
//      also re-reads `authorized_keys` every 10 s (`Config::recheck`), so the
//      session ends with `web session ended`.
//    - The next offer. Pressing Connect at once reaches the runner before its
//      next heartbeat tells the relay the key is gone, so the door answers
//      `refused a web session offer from a device not enrolled here`. Once
//      the relay has caught up, the relay refuses first ("doesn't list this
//      browser yet"); that is recorded as `relayCaughtUp`.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const DEAD_SCRATCH = 'farcooler-744a502b91a7'
const HOUR = 3_600_000

const settle = async (page, done, ms, each) => {
  let text = ''
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    await page.waitForTimeout(500)
    text = await page.locator('body').innerText().catch(() => '')
    if (each) await each()
    if (done(text)) break
  }
  return text
}
const live = t => /Connected directly|Connected through/.test(t)
const refused = t => /Can’t connect to/.test(t)
// crates/web passkey.rs: a P-256 SPKI is this prefix, then the 65-byte point.
const P256_SPKI_PREFIX = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex')
const sshString = bytes => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  return Buffer.concat([length, Buffer.from(bytes)])
}

// The `SHA256:` fingerprint `client list` shows for a passkey device key: the
// `sk-ecdsa-sha2-nistp256@openssh.com` blob that `passkey::public_line_for`
// writes (point and rp id), hashed as `ssh-keygen -lf` does.
export const passkeyFingerprint = (spki, rpId) => {
  const der = Buffer.from(spki)
  const point = der.subarray(P256_SPKI_PREFIX.length)
  if (!der.subarray(0, P256_SPKI_PREFIX.length).equals(P256_SPKI_PREFIX) || point.length !== 65 || point[0] !== 4) return null
  const blob = Buffer.concat([sshString(Buffer.from('sk-ecdsa-sha2-nistp256@openssh.com')), sshString(Buffer.from('nistp256')), sshString(point), sshString(Buffer.from(rpId))])
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

// This window's device key fingerprint, or null before the owner has signed
// in. Only a passkey this holder's virtual authenticator made counts: the id
// the page stored must be one of its credentials. Its private half stays here.
export const ownFingerprint = async ({ page, cdp, authenticatorId }) => {
  const stored = await page
    .evaluate(
      () =>
        new Promise(resolve => {
          // Read only: if the app hasn't made its database yet, abort the
          // upgrade rather than leave an empty one in its way.
          const open = indexedDB.open('farcooler', 1)
          open.onupgradeneeded = () => open.transaction.abort()
          open.onerror = () => resolve(null)
          open.onsuccess = () => {
            try {
              const get = open.result.transaction('device', 'readonly').objectStore('device').get('this')
              get.onerror = () => resolve(null)
              get.onsuccess = () => {
                const p = get.result?.passkey
                open.result.close()
                resolve(p?.id && p?.spki ? { id: Array.from(p.id), spki: Array.from(p.spki) } : null)
              }
            } catch {
              open.result.close()
              resolve(null)
            }
          }
        }),
    )
    .catch(() => null)
  if (!stored) return null
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId })
  const id = Buffer.from(stored.id).toString('base64')
  const own = credentials.find(c => Buffer.from(c.credentialId, 'base64').toString('base64') === id)
  return own?.rpId ? passkeyFingerprint(stored.spki, own.rpId) : null
}

const clients = () => JSON.parse(execFileSync('farcooler-canary', ['client', 'list', '--json'], { encoding: 'utf8' })).clients

// The box the owner reads. Put back if the app re-renders over it.
const banner = (page, lines) =>
  page
    .evaluate(lines => {
      if (document.getElementById('ov1657-banner')) return
      const box = document.createElement('div')
      box.id = 'ov1657-banner'
      box.style.cssText =
        'position:fixed;left:16px;right:16px;bottom:16px;z-index:2147483647;padding:14px 16px;border-radius:10px;' +
        'background:#fde68a;color:#111;font:14px/1.45 -apple-system,system-ui,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.25)'
      const head = document.createElement('div')
      head.textContent = 'Connected. Now paste these two lines into Terminal.app (they revoke only this scratch window):'
      head.style.fontWeight = '600'
      const pre = document.createElement('pre')
      pre.textContent = lines.join('\n')
      pre.style.cssText = 'margin:8px 0 0;padding:8px;background:#fff;border-radius:6px;user-select:all;white-space:pre-wrap'
      box.append(head, pre)
      document.body.append(box)
    }, lines)
    .catch(() => {})

export default async state => {
  const { page, events, log } = state
  const baseline = new Set(JSON.parse(readFileSync(join(state.dir, 'baseline.json'), 'utf8')).clients.map(c => c.clientId))

  // 1. The owner signs in and joins; the new device is this window's key.
  // Only a device whose key is this window's own is the scratch key.
  let scratch
  let own = null
  const ignored = new Set()
  const joinDeadline = Date.now() + 6 * HOUR
  while (!scratch && Date.now() < joinDeadline) {
    await page.waitForTimeout(3000)
    own ??= await ownFingerprint(state)
    for (const c of clients().filter(c => !baseline.has(c.clientId))) {
      if (own && c.fingerprint === own) scratch = c
      else if (own && !ignored.has(c.clientId)) {
        ignored.add(c.clientId)
        log('revoke.ignored', { clientId: c.clientId, label: c.label, fingerprint: c.fingerprint, own })
      }
    }
  }
  if (!scratch) return { error: 'this window’s key never joined within 6 hours', own, ignored: [...ignored] }
  const joinedAt = new Date().toISOString()
  log('revoke.joined', { clientId: scratch.clientId, label: scratch.label, fingerprint: scratch.fingerprint })

  // 2. Connect.
  const from = Date.now()
  let text = await settle(
    page,
    t => live(t),
    120_000,
    async () => {
      const connect = page.getByRole('button', { name: 'Connect', exact: true })
      if (await connect.count()) await connect.first().click().catch(() => {})
    },
  )
  if (!live(text)) return { error: 'never connected before the revoke', joinedAt, scratch, text: text.slice(0, 500) }
  const connectedAt = new Date().toISOString()
  const lines = [`farcooler-canary client revoke ${scratch.clientId}`, `farcooler-canary client revoke ${DEAD_SCRATCH}`]
  await banner(page, lines)
  log('revoke.waiting', { lines })

  // 3a. The owner's revoke ends the live session.
  text = await settle(page, t => !live(t), 6 * HOUR, () => banner(page, lines))
  const droppedAt = new Date().toISOString()
  const dropped = text.slice(0, 500)
  log('revoke.dropped', { text: dropped.slice(0, 200) })
  await page.screenshot({ path: join(state.shots, 'revoked-live.png') })

  // 3b. Reconnect straight away, before the relay hears the key list changed.
  const connect = page.getByRole('button', { name: 'Connect', exact: true })
  await connect.first().click({ timeout: 15_000 }).catch(() => {})
  const clicked = new Date().toISOString()
  text = await settle(page, t => refused(t) || live(t), 30_000)
  await page.screenshot({ path: join(state.shots, 'revoked-reconnect.png') })
  return {
    scratch: { clientId: scratch.clientId, label: scratch.label, fingerprint: scratch.fingerprint },
    joinedAt,
    connectedAt,
    droppedAt,
    dropped,
    clicked,
    settled: new Date().toISOString(),
    text: text.slice(0, 500),
    relayCaughtUp: /doesn’t list this browser/.test(text),
    reconnected: live(text),
    touches: events.filter(e => e.at >= from && e.kind === 'passkey.credentialAsserted').length,
  }
}
