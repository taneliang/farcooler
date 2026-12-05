// A device key the runner doesn't trust, refused by the runner itself.
//
// Dropped in when the holder starts, so one sitting does everything:
//
// 1. **Waits for the owner's sign-in and join.** It polls `client list` until
//    a device appears that `DIR/baseline.json` (taken before the sitting)
//    doesn't have. That is this window's scratch key.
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
  let scratch
  const joinDeadline = Date.now() + 6 * HOUR
  while (!scratch && Date.now() < joinDeadline) {
    await page.waitForTimeout(3000)
    scratch = clients().find(c => !baseline.has(c.clientId))
  }
  if (!scratch) return { error: 'no new device joined within 6 hours' }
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
