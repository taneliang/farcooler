import { b64url, type VaultCall } from './vault'
import { deleteCopy } from './saved-copies'
// Keep emergency sign-out available when the shared WASM module cannot load.
import words from '../../../../crates/client/src/testdata/recovery-view.json'

interface Session {
  device: { passkey?: { id: Uint8Array } }
  copyWork?: Promise<void>
  signingOut?: boolean
}

interface Deps {
  session(): Session | null
  call: VaultCall
  forget(): Promise<unknown>
  /// End this browser's session keys on their runners (end-keys.ts, ov-2144).
  /// Answers with the names of the runners where that couldn't be confirmed;
  /// asked again, it tries only those.
  endKeys(): Promise<string[]>
  dropSecret(): void
  /// Told as Sign Out is chosen, while the page still has its connections.
  leaving(): void
}

async function settled(work: Promise<unknown>, waitMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work.then(() => true, () => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), waitMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/// Finish outstanding writes before deleting the shared copy. An unconfirmed
/// delete requires either retry or an explicit choice to sign out anyway. So
/// does a runner that may still take this browser's session key, by name.
export function installSignOut(form: HTMLFormElement, dialog: HTMLDialogElement, deps: Deps, waitMs = 2_000): () => boolean {
  const title = dialog.querySelector<HTMLHeadingElement>('#sign-out-title')!
  const detail = dialog.querySelector<HTMLElement>('#sign-out-detail')!
  const retry = dialog.querySelector<HTMLButtonElement>('#sign-out-retry')!
  const anyway = dialog.querySelector<HTMLButtonElement>('#sign-out-anyway')!
  anyway.textContent = words.anyway
  const say = (heading: string, ...paragraphs: string[]) => {
    title.textContent = heading
    detail.replaceChildren(...paragraphs.map(text => {
      const p = document.createElement('p')
      p.textContent = text
      return p
    }))
  }
  dialog.addEventListener('cancel', event => event.preventDefault())
  let running = false
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (running) return
    running = true
    deps.leaving()
    deps.dropSecret()
    const active = deps.session()
    if (active) active.signingOut = true
    let deleted = false
    const deleteOnce = async () => {
      const ready = await settled(active?.copyWork ?? Promise.resolve(), waitMs)
      const passkey = active?.device.passkey
      deleted = ready && (!passkey || await deleteCopy(deps.call, b64url(passkey.id), waitMs))
    }
    const attempt = async () => {
      say(words.signingOut)
      retry.hidden = anyway.hidden = true
      if (!dialog.open) dialog.showModal()
      // The keys first: `forget` ends the connections they are revoked over.
      const [missed] = await Promise.all([deps.endKeys(), deleted ? null : deleteOnce()])
      // The Worker's Clear-Site-Data also covers a storage call that stalls.
      await settled(deps.forget(), waitMs)
      if (deleted && !missed.length) return form.submit()
      const keys = words.keysDetail.replace('{runners}', () => new Intl.ListFormat('en').format(missed))
      if (!missed.length) say(words.deleteTitle, `${words.deleteDetail} ${words.deleteNext}`)
      else if (deleted) say(words.keysTitle, `${keys} ${words.keysNext}`)
      // Each problem on its own, then the one thing to do about both.
      else say(words.bothTitle, words.deleteDetail, keys, words.bothNext)
      retry.textContent = missed.length ? words.keysRetry : words.retry
      retry.onclick = () => void attempt()
      anyway.onclick = () => form.submit()
      retry.hidden = anyway.hidden = false
      retry.focus()
    }
    void attempt()
  })
  return () => running
}
