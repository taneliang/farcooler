// The Account sheet, for account-capture.mjs (ov-1561): the page's own markup,
// stylesheet and sheet code (src/client/account.ts) over a relay answer the
// capture hands in, instead of the relay. The view model is crates/client
// `account_view`'s, computed by the capture through ACCOUNT_VIEW_BIN, since
// the page can't load the wasm core here: `window.views` holds its answer
// before the overview (`loading`) and after (`full`).

import { AccountSheet, type AccountView } from '../../src/client/account'
import { harnessShell } from './harness-shell'

const w = window as any
harnessShell()

const sheet = new AccountSheet(document.getElementById('account') as HTMLDialogElement, {
  call: async route => (route === 'account/web/overview' ? { status: 200, body: w.overview } : { status: 200, body: { ok: true } }),
  sign: async () => {
    throw new Error('declined')
  },
  data: () => new Uint8Array(),
  proof: () => '',
  present: overview => (overview === 'null' ? w.views.loading : w.views.full) as AccountView,
  who: () => ({ account: 'user_KIM', keyLine: w.keyLine }),
  signedOut: () => {},
  now: () => w.now,
})
await sheet.open()
// Open the confirmation on this browser's row: the longest words a row shows.
if (w.confirm) {
  const row = [...document.querySelectorAll('#account li')].find(li => li.querySelector('.account-badge'))
  ;(row?.querySelector('.account-row-actions button:last-child') as HTMLButtonElement | null)?.click()
}
w.done = true
