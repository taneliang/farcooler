// A device key the runner doesn't trust, refused by the runner itself.
//
// The scratch window connects, then waits while the owner runs
// `farcooler-canary client revoke <scratch id>` in Terminal.app (agents are
// refused there). Two refusals follow, both only the runner can log:
//
// - **The live session.** The door re-reads `authorized_keys` every 10 s
//   (`Config::recheck`) and ends the session: `web session ended …
//   reason=revoked`.
// - **The next offer.** Pressing Connect at once reaches the runner before its
//   next heartbeat tells the relay the key is gone, so the door answers
//   `refused a web session offer from a device not enrolled here`. Once the
//   relay has caught up, the relay refuses first ("doesn't list this browser
//   yet"); that is recorded too, as `relayCaughtUp`.
//
// Only the scratch key is revoked: this profile's virtual passkey, never a
// device the owner uses.
const settle = async (page, done, ms) => {
  let text = ''
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    await page.waitForTimeout(500)
    text = await page.locator('body').innerText()
    if (done(text)) break
  }
  return text
}
const live = t => /Connected directly|Connected through/.test(t)
const refused = t => /Can’t connect to/.test(t)

export default async state => {
  const { page, events } = state
  const from = Date.now()
  let text = await page.locator('body').innerText()
  if (!live(text)) {
    const connect = page.getByRole('button', { name: 'Connect', exact: true })
    if (await connect.count()) await connect.first().click()
    text = await settle(page, live, 30_000)
    if (!live(text)) return { error: 'never connected before the revoke', text: text.slice(0, 500) }
  }
  const connectedAt = new Date().toISOString()
  state.log('revoke.waiting', { hint: 'run client revoke for the scratch id in Terminal.app now' })

  // Wait for the owner's revoke to end the live session (up to 10 minutes).
  text = await settle(page, t => !live(t), 600_000)
  const droppedAt = new Date().toISOString()
  const dropped = text.slice(0, 500)
  await page.screenshot({ path: state.shots + '/revoked-live.png' })

  // Reconnect straight away, before the relay hears the key list changed.
  const connect = page.getByRole('button', { name: 'Connect', exact: true })
  await connect.first().click({ timeout: 15_000 }).catch(() => {})
  const clicked = new Date().toISOString()
  text = await settle(page, t => refused(t) || live(t), 30_000)
  await page.screenshot({ path: state.shots + '/revoked-reconnect.png' })
  return {
    from: new Date(from).toISOString(),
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
