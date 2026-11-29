/// The Account sheet (ov-1549): the account's devices, app installs and
/// runners, and removing one or signing out everywhere.
///
/// Every change is signed with this browser's passkey, with the person
/// verified, and the relay checks that signature and that this browser is a
/// confirmed device of the account before it changes anything
/// (services/relay/src/account-web.ts). Each change only takes something
/// away. What the sheet says, and which rows may be removed, come from
/// crates/client `account_view` (R-112); this draws it and makes the calls.
/// Names come from other devices and are set as text, never as markup.

export type ChangeAction = 'remove-device' | 'remove-install' | 'remove-runner' | 'remove-pairing' | 'sign-out-everywhere'

export interface Answer {
  status: number
  body: any
}

/// One row, as `account_view` words it.
export interface Row {
  action: ChangeAction
  id: string
  route: string
  field: string
  name: string
  detail: string
  badge: string | null
  /// Why there is no Remove button, for a Member; null when there is one.
  why: string | null
  confirm: string
  removed: string
}

export interface AccountView {
  title: string
  close: string
  loading: string
  loadFailed: string
  signedInAs: string
  remove: string
  cancel: string
  asking: string
  sections: { title: string; lead: string; rows: Row[] }[]
  everywhere: { title: string; detail: string; button: string; asking: string; done: string; doneIncomplete: string }
  refusals: Record<string, string>
}

/// What a refusal says: the row's own reason for `not_admin`, otherwise the
/// view's words, and any word it doesn't know reads as out of reach.
export function said(view: AccountView, word: string, row: Row | null): string {
  if (word === 'not_admin' && row?.why) return row.why
  return view.refusals[word] ?? view.refusals.unreachable
}

export interface ChangeDeps {
  /// `POST /api/relay/<route>`.
  call: (route: string, body: unknown) => Promise<Answer>
  /// The passkey signs `data` with the person verified. Throws `declined` or `failed`.
  sign: (data: Uint8Array) => Promise<{ authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer; signature: ArrayBuffer }>
  /// crates/web `accountChangeData` and `accountChangeProof`.
  data: (account: string, challenge: string, keyLine: string, action: string, subject: string) => Uint8Array
  proof: (account: string, challenge: string, keyLine: string, action: string, subject: string, signed: { authenticatorData: ArrayBuffer; clientDataJSON: ArrayBuffer; signature: ArrayBuffer }) => string
}

export type Changed = { ok: true; body: any } | { ok: false; word: string }

/// Make one change: a fresh challenge, one verified touch, then the change
/// with its proof. The relay decides; this only carries it.
export async function change(
  deps: ChangeDeps,
  who: { account: string; keyLine: string },
  action: ChangeAction,
  route: string,
  fields: Record<string, string>,
  subject: string | null,
): Promise<Changed> {
  // The relay is given the key as a bare two-token line, as at registration.
  const bare = who.keyLine.trim().split(/\s+/).slice(0, 2).join(' ')
  const minted = await deps.call('directory/devices/challenge', {}).catch(() => null)
  if (minted?.status === 401) return { ok: false, word: 'signed_out' }
  const challenge = minted?.status === 200 ? minted.body?.challenge : undefined
  if (typeof challenge !== 'string') return { ok: false, word: 'unreachable' }
  let proof: string
  try {
    const signed = await deps.sign(deps.data(who.account, challenge, bare, action, subject ?? ''))
    proof = deps.proof(who.account, challenge, bare, action, subject ?? '', signed)
  } catch (e) {
    return { ok: false, word: (e as Error).message === 'declined' ? 'declined' : 'proof' }
  }
  const answer = await deps.call(`account/web/${route}`, { ...fields, challenge, keyA: bare, proof }).catch(() => null)
  if (!answer || answer.status >= 500 || answer.status === 429) return { ok: false, word: 'unreachable' }
  if (answer.status === 401) return { ok: false, word: 'signed_out' }
  if (answer.status === 200 && answer.body?.ok !== false) return { ok: true, body: answer.body }
  // Already gone: a revoked device answers `ok: false`, anything else a 404.
  if (answer.status === 200 || answer.status === 404) return { ok: false, word: 'gone' }
  return { ok: false, word: typeof answer.body?.error === 'string' ? answer.body.error : 'unreachable' }
}

/// This browser's key fingerprint, as `ssh-keygen -lf` and the relay print it.
export async function fingerprintOf(keyLine: string): Promise<string | null> {
  const blob = keyLine.trim().split(/\s+/)[1]
  if (!blob) return null
  try {
    const bytes = Uint8Array.from(atob(blob), c => c.charCodeAt(0))
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return `SHA256:${btoa(String.fromCharCode(...digest)).replace(/=+$/, '')}`
  } catch {
    return null
  }
}

export interface AccountDeps extends ChangeDeps {
  /// crates/web `accountView`, parsed: the overview's JSON (`null` before
  /// there is one), this browser's fingerprint, and now.
  present: (overview: string, here: string, now: number) => AccountView
  /// The signed-in account and this browser's passkey, or null when this
  /// browser has none yet.
  who: () => { account: string; keyLine: string } | null
  /// After signing out everywhere: this browser's session has ended too.
  signedOut: () => void
  now?: () => number
}

/// The sheet. Built from scratch on each open, as Saved Copies is.
export class AccountSheet {
  private generation = 0
  private busy = false

  constructor(private readonly dialog: HTMLDialogElement, private readonly deps: AccountDeps) {
    dialog.addEventListener?.('close', () => this.generation++)
  }

  async open(): Promise<void> {
    const generation = ++this.generation
    const now = (this.deps.now ?? Date.now)()
    this.busy = false
    const before = this.deps.present('null', '', now)
    this.dialog.replaceChildren()
    const bar = el('header', 'account-bar')
    const heading = el('h2')
    heading.textContent = before.title
    heading.id = 'account-title'
    const close = el('button', 'quiet')
    close.type = 'button'
    close.textContent = before.close
    close.onclick = () => this.dialog.close()
    bar.append(heading, close)
    const email = el('p', 'account-email')
    const status = el('p', 'account-status')
    status.setAttribute('role', 'status')
    status.textContent = before.loading
    const body = el('div')
    this.dialog.append(bar, email, status, body)
    if (!this.dialog.open) this.dialog.showModal()

    const answer = await this.deps.call('account/web/overview', {}).catch(() => null)
    if (generation !== this.generation) return
    if (answer?.status !== 200) {
      status.textContent = answer?.status === 401 ? said(before, 'signed_out', null) : before.loadFailed
      return
    }
    const who = this.deps.who()
    const here = (who && (await fingerprintOf(who.keyLine))) ?? ''
    if (generation !== this.generation) return
    const view = this.deps.present(JSON.stringify(answer.body), here, now)
    email.textContent = view.signedInAs
    status.textContent = ''
    for (const section of view.sections) body.append(this.section(view, section, status, generation))
    body.append(this.everywhere(view, generation))
  }

  private section(view: AccountView, section: AccountView['sections'][number], status: HTMLElement, generation: number): HTMLElement {
    const node = el('section', 'account-section')
    const h = el('h3')
    h.textContent = section.title
    const p = el('p')
    p.textContent = section.lead
    const list = el('ul')
    for (const row of section.rows) list.append(this.row(view, row, status, generation))
    node.append(h, p, list)
    return node
  }

  private row(view: AccountView, row: Row, status: HTMLElement, generation: number): HTMLElement {
    const item = el('li')
    const words = el('div', 'account-row-words')
    const name = el('strong')
    name.textContent = row.name
    const detail = el('span')
    detail.textContent = row.detail
    words.append(name, detail)
    if (row.badge) {
      const badge = el('span', 'account-badge')
      badge.textContent = row.badge
      words.append(badge)
    }
    const actions = el('div', 'account-row-actions')
    if (row.why) {
      const why = el('span', 'account-why')
      why.textContent = row.why
      words.append(why)
    } else {
      const remove = el('button', 'quiet')
      remove.type = 'button'
      remove.textContent = view.remove
      remove.onclick = () => this.confirm(view, item, remove, row, status, generation)
      actions.append(remove)
    }
    item.append(words, actions)
    return item
  }

  /// Ask once more, in the row, saying what removing it does. Then the
  /// passkey: its prompt is where the person says yes for real.
  private confirm(view: AccountView, item: HTMLElement, remove: HTMLButtonElement, row: Row, status: HTMLElement, generation: number): void {
    if (this.busy) return
    const ask = el('div', 'account-confirm')
    const effect = el('p')
    effect.textContent = row.confirm
    // Said here, beside the buttons, where a phone's screen still shows it.
    const note = el('p', 'account-note')
    note.setAttribute('role', 'status')
    const buttons = el('div', 'actions')
    const cancel = el('button', 'quiet')
    cancel.type = 'button'
    cancel.textContent = view.cancel
    const yes = el('button', 'quiet', 'danger')
    yes.type = 'button'
    yes.textContent = view.remove
    cancel.onclick = () => {
      ask.remove()
      remove.hidden = false
    }
    yes.onclick = async () => {
      if (this.busy) return
      this.busy = true
      yes.disabled = cancel.disabled = true
      note.textContent = view.asking
      const done = await this.make(row.action, row.route, { [row.field]: row.id }, row.id)
      this.busy = false
      if (generation !== this.generation) return
      if (done.ok || done.word === 'gone') {
        item.remove()
        status.textContent = done.ok ? row.removed : said(view, 'gone', row)
        return
      }
      note.textContent = said(view, done.word, row)
      yes.disabled = cancel.disabled = false
    }
    buttons.append(cancel, yes)
    ask.append(effect, note, buttons)
    remove.hidden = true
    item.append(ask)
  }

  private everywhere(view: AccountView, generation: number): HTMLElement {
    const words = view.everywhere
    const section = el('section', 'account-section')
    const h = el('h3')
    h.textContent = words.title
    const p = el('p')
    p.textContent = words.detail
    const note = el('p', 'account-note')
    note.setAttribute('role', 'status')
    const buttons = el('div', 'actions')
    const go = el('button', 'quiet', 'danger')
    go.type = 'button'
    go.textContent = words.button
    go.onclick = async () => {
      if (this.busy) return
      this.busy = true
      go.disabled = true
      note.textContent = words.asking
      const done = await this.make('sign-out-everywhere', 'signout-all', {}, null)
      this.busy = false
      if (generation !== this.generation) return
      if (done.ok) {
        note.textContent = done.body?.complete === false ? words.doneIncomplete : words.done
        this.deps.signedOut()
        return
      }
      note.textContent = said(view, done.word, null)
      go.disabled = false
    }
    buttons.append(go)
    section.append(h, p, note, buttons)
    return section
  }

  private async make(action: ChangeAction, route: string, fields: Record<string, string>, subject: string | null): Promise<Changed> {
    const who = this.deps.who()
    if (!who) return { ok: false, word: 'no_passkey' }
    return await change(this.deps, who, action, route, fields, subject)
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...classes: string[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (classes.length) node.className = classes.join(' ')
  return node
}
