// Pin Cosmo to a host key it doesn't have, reload, and connect. The page
// must refuse with host_key_changed and ask for no passkey touch. `restore`
// puts the real pin back.
import { readDevice } from './state.mjs'

const setPin = (page, id, hostKey) =>
  page.evaluate(
    ([id, hostKey]) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('farcooler', 1)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const store = open.result.transaction('device', 'readwrite').objectStore('device')
          const get = store.get('this')
          get.onsuccess = () => {
            const d = get.result
            const r = d.runners.find(r => r.id === id)
            r.host_key = hostKey
            const put = store.put(d, 'this')
            put.onsuccess = () => (open.result.close(), resolve(true))
            put.onerror = () => reject(put.error)
          }
        }
      }),
    [id, hostKey],
  )

export async function wrongPin(state, wrong) {
  const { page, events } = state
  const before = await readDevice(page)
  const runner = before.runners.find(r => r.label === 'Cosmo')
  state.realPin ??= runner.host_key
  await setPin(page, runner.id, wrong)
  const from = Date.now()
  await page.reload()
  await page.waitForTimeout(4000)
  let text = await page.locator('body').innerText()
  let clicked = null
  if (/Can’t connect|Connect\b/.test(text) && !/Can’t connect to Cosmo/.test(text)) {
    await page.getByRole('button', { name: 'Connect', exact: true }).first().click({ timeout: 10_000 }).catch(() => {})
    clicked = new Date().toISOString()
  }
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline && !/Can’t connect to/.test(text)) {
    await page.waitForTimeout(1000)
    text = await page.locator('body').innerText()
  }
  await page.screenshot({ path: state.shots + '/wrong-pin.png' })
  return {
    from: new Date(from).toISOString(),
    clicked,
    settled: new Date().toISOString(),
    pinned: wrong,
    real: state.realPin,
    text: text.slice(0, 600),
    touches: events.filter(e => e.at >= from && e.kind === 'passkey.credentialAsserted').map(e => new Date(e.at).toISOString()),
  }
}

export async function restore(state) {
  const { page } = state
  const d = await readDevice(page)
  await setPin(page, d.runners.find(r => r.label === 'Cosmo').id, state.realPin)
  return { restored: state.realPin, now: (await readDevice(page)).runners.map(r => r.host_key) }
}
