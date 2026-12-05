// The passkey step-up refused two ways, against the real runner:
// - cancelled: the credential is taken out of the virtual authenticator, so
//   the prompt fails as a dismissed one does, and Use Passkey is cancelled;
// - failed: the authenticator answers with a bogus signature, which only the
//   runner's sshd can judge.
// The credential is held in this process's memory and put back; it is never
// written to disk.
// After a reload the page may wait on Connect to Cosmo: press it.
const press = async page => {
  await page.waitForTimeout(3000)
  const connect = page.getByRole('button', { name: 'Connect', exact: true })
  if (await connect.count()) {
    await connect.first().click()
    return new Date().toISOString()
  }
  return null
}

const settle = async (page, done, ms = 75_000) => {
  let text = ''
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    await page.waitForTimeout(1000)
    text = await page.locator('body').innerText()
    if (done(text)) break
  }
  return text
}

export async function cancelled(state) {
  const { page, cdp, authenticatorId, events } = state
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId })
  state.kept = credentials
  for (const c of credentials) await cdp.send('WebAuthn.removeCredential', { authenticatorId, credentialId: c.credentialId })
  const from = Date.now()
  await page.reload()
  const clicked = await press(page)
  let text = await settle(page, t => /Use Passkey|Can’t connect to|Connected directly|Connected through/.test(t))
  const asked = /Use Passkey/.test(text) ? new Date().toISOString() : null
  let cancelledAt = null
  if (asked) {
    await page.getByRole('button', { name: 'Cancel', exact: true }).first().click({ timeout: 10_000 })
    cancelledAt = new Date().toISOString()
    text = await settle(page, t => /Can’t connect to|Connected directly|Connected through/.test(t), 20_000)
  }
  await page.screenshot({ path: state.shots + '/passkey-cancelled.png' })
  for (const c of state.kept) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: c })
  return {
    from: new Date(from).toISOString(), clicked, asked, cancelledAt, settled: new Date().toISOString(),
    text: text.slice(0, 500),
    touches: events.filter(e => e.at >= from && e.kind === 'passkey.credentialAsserted').length,
    restored: (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length,
  }
}

export async function failed(state) {
  const { page, cdp, authenticatorId, events } = state
  await cdp.send('WebAuthn.setResponseOverrideBits', { authenticatorId, isBogusSignature: true })
  const from = Date.now()
  let text
  let clicked = null
  try {
    await page.reload()
    clicked = await press(page)
    text = await settle(page, t => /Use Passkey|Can’t connect to|Connected directly|Connected through/.test(t))
  } finally {
    await cdp.send('WebAuthn.setResponseOverrideBits', { authenticatorId, isBogusSignature: false })
  }
  await page.screenshot({ path: state.shots + '/passkey-failed.png' })
  return {
    from: new Date(from).toISOString(), clicked, settled: new Date().toISOString(),
    text: text.slice(0, 500),
    touches: events.filter(e => e.at >= from && e.kind === 'passkey.credentialAsserted').length,
  }
}
