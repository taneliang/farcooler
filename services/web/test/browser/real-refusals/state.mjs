// What the scratch window shows and keeps: the page's text, and the device
// record's runners and pins. Never the node key or anything secret.
export const readDevice = page =>
  page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('farcooler', 1)
        // Read only: never make the app's database before the app does.
        open.onupgradeneeded = () => open.transaction.abort()
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const get = open.result.transaction('device', 'readonly').objectStore('device').get('this')
          get.onerror = () => reject(get.error)
          get.onsuccess = () => {
            const d = get.result
            open.result.close()
            resolve(
              d && {
                account: d.account,
                passkey: !!d.passkey,
                registered: d.registered,
                runners: (d.runners ?? []).map(r => ({ id: r.id, label: r.label, user: r.user, why: r.why, host_key: r.host_key })),
              },
            )
          }
        }
      }),
  )

export default async ({ page }) => ({
  url: page.url().split('?')[0],
  text: (await page.locator('body').innerText()).slice(0, 2000),
  device: await readDevice(page).catch(e => String(e)),
})
