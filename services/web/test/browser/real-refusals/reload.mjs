// Reload and connect if the page offers Connect; report where it settles.
export default async ({ page, events }) => {
  const from = Date.now()
  await page.reload()
  let text = ''
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000)
    text = await page.locator('body').innerText()
    if (/Connected directly|Connected through a relay|Can’t connect to|Use Passkey/.test(text)) break
    const connect = page.getByRole('button', { name: 'Connect', exact: true })
    if (i > 3 && (await connect.count())) await connect.first().click().catch(() => {})
  }
  return {
    from: new Date(from).toISOString(),
    settled: new Date().toISOString(),
    text: text.slice(0, 300),
    touches: events.filter(e => e.at >= from && e.kind === 'passkey.credentialAsserted').length,
  }
}
