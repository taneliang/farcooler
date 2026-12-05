// Press Connect and report what the page settles on, with the passkey
// touches the virtual authenticator answered in between.
export async function connect({ page, events }, { waitMs = 30_000 } = {}) {
  const from = Date.now()
  const button = page.getByRole('button', { name: 'Connect', exact: true })
  await button.first().click({ timeout: 10_000 })
  const clicked = new Date().toISOString()
  // Settled: a refusal on screen, the Use Passkey screen, or a terminal list.
  const deadline = Date.now() + waitMs
  let text = ''
  while (Date.now() < deadline) {
    await page.waitForTimeout(1000)
    text = await page.locator('body').innerText()
    if (/Can’t connect to|Use Passkey/.test(text)) break
    if (!/Connecting to/.test(text) && Date.now() - from > 8000) break
  }
  return {
    clicked,
    settled: new Date().toISOString(),
    text: text.slice(0, 1200),
    touches: events.filter(e => e.at >= from && e.kind === 'passkey.credentialAsserted').length,
  }
}
export default state => connect(state)
