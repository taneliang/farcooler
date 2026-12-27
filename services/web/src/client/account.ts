/// The Account sheet (ov-1549): the account's devices, app installs and
/// runners, and removing one or signing out everywhere.
///
/// Every change is signed with this browser's passkey, with the person
/// verified, and the relay checks that signature and that this browser is a
/// confirmed device of the account before it changes anything
/// (services/relay/src/account-web.ts). Each change only takes something
/// away. A runner's invitations (ov-1588) are the one thing added here, and
/// they take no passkey because they grant nothing. What the sheet says, and which rows may be removed, come from
/// crates/client `account_view` (R-112); this draws it and makes the calls.
/// Names come from other devices and are set as text, never as markup.

import { withPasskeyDetail } from './passkey-errors'
import { invite, runnerInvitations, takeBack } from './invitations'

export type ChangeAction = 'remove-device' | 'remove-install' | 'remove-runner' | 'remove-pairing' | 'sign-out-everywhere'

export interface Answer {
  status: number
  body: any
}

/// One row, as `account_view` words it.
export interface Row {
  /// A runner whose invitations this account may give (ov-1588), and the
  /// heading its panel shows.
  invite?: boolean
  inviteTitle?: string | null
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
  /// A runner's host name and install id, as `account_view` words them
  /// (ov-1719); absent or null for other rows.
  machine?: string | null
  /// Said when another runner has this name too.
  shared?: string | null
  /// Whether this account may rename the runner in place.
  renamable?: boolean
}

/// `account_view`'s words for renaming a runner in place (ov-1719).
export interface RenameWords {
  open: string
  label: string
  save: string
  cancel: string
  saving: string
  done: string
  refusals: Record<string, string>
}

/// Rename runner `id` to `name`: the relay refuses a name its team already
/// has. No passkey: a name grants nothing, and nothing dials by it.
export async function renameRunner(call: ChangeDeps['call'], id: string, name: string): Promise<Changed> {
  const answer = await call('account/web/runners/rename', { runner: id, name }).catch(() => null)
  if (!answer || answer.status >= 500 || answer.status === 429) return { ok: false, word: 'unreachable' }
  if (answer.status === 401) return { ok: false, word: 'signed_out' }
  if (answer.status === 200 && answer.body?.ok) return { ok: true, body: answer.body }
  if (answer.status === 404) return { ok: false, word: 'gone' }
  return { ok: false, word: typeof answer.body?.error === 'string' ? answer.body.error : 'unreachable' }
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
  invitations: InvitationWords
  rename?: RenameWords
}

/// `account_view`'s words for a runner's invitations (ov-1588).
export interface InvitationWords {
  open: string
  lead: string
  loading: string
  loadFailed: string
  none: string
  nobody: string
  who: string
  level: string
  levels: Record<'member' | 'viewer', string>
  invitedAs: Record<'member' | 'viewer', string>
  unnamed: string
  send: string
  sent: string
  takeBack: string
  takenBack: string
  failed: string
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

/// The page `/account` asks for the sheet (ov-1611), and `/account/<runner>`
/// for one runner marked in it; null for any other path.
export function accountLink(path: string): { runner?: string } | null {
  if (path === '/account') return {}
  const runner = /^\/account\/([0-9a-f-]{36})$/.exec(path)?.[1]
  return runner ? { runner } : null
}

/// The sheet. Built from scratch on each open, as Saved Copies is.
export class AccountSheet {
  private generation = 0
  private busy = false
  /// The runner the connect email's link named, if this open came from one.
  private marked: string | undefined

  constructor(private readonly dialog: HTMLDialogElement, private readonly deps: AccountDeps) {
    dialog.addEventListener?.('close', () => this.generation++)
  }

  async open(marked?: string): Promise<void> {
    this.marked = marked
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
    body.querySelector?.('.account-marked')?.scrollIntoView({ block: 'center' })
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
    const item = el('li', ...(row.action === 'remove-runner' && row.id === this.marked ? ['account-marked'] : []))
    const words = el('div', 'account-row-words')
    const name = el('strong')
    name.textContent = row.name
    const detail = el('span')
    detail.textContent = row.detail
    words.append(name, detail)
    for (const line of [row.machine, row.shared]) {
      if (!line) continue
      const said = el('span', line === row.shared ? 'account-why' : 'account-machine')
      said.textContent = line
      words.append(said)
    }
    if (row.badge) {
      const badge = el('span', 'account-badge')
      badge.textContent = row.badge
      words.append(badge)
    }
    const actions = el('div', 'account-row-actions')
    if (row.renamable && view.rename) {
      const words = view.rename
      const open = el('button', 'quiet')
      open.type = 'button'
      open.textContent = words.open
      open.onclick = () => this.rename(words, item, open, name, row, status, generation)
      actions.append(open)
    }
    if (row.invite && view.invitations) {
      const open = el('button', 'quiet')
      open.type = 'button'
      open.textContent = view.invitations.open
      open.setAttribute('aria-expanded', 'false')
      let panel: HTMLElement | null = null
      open.onclick = () => {
        if (panel) {
          panel.remove()
          panel = null
          open.setAttribute('aria-expanded', 'false')
          return
        }
        const shown = el('div', 'account-invitations')
        panel = shown
        item.append(shown)
        open.setAttribute('aria-expanded', 'true')
        void this.invitations(view.invitations, shown, row, generation, () => panel === shown)
      }
      actions.append(open)
    }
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
      note.textContent = withPasskeyDetail(done.word, said(view, done.word, row))
      yes.disabled = cancel.disabled = false
    }
    buttons.append(cancel, yes)
    ask.append(effect, note, buttons)
    remove.hidden = true
    item.append(ask)
  }

  /// Rename a runner in place (ov-1719): a field with its name, Save and
  /// Cancel, in the row. The new name shows at once; nothing else reloads.
  private rename(words: RenameWords, item: HTMLElement, open: HTMLButtonElement, name: HTMLElement, row: Row, status: HTMLElement, generation: number): void {
    if (item.querySelector?.('.account-rename')) return
    const form = el('form', 'account-rename')
    const label = el('label')
    const caption = el('span')
    caption.textContent = words.label
    const input = el('input')
    input.type = 'text'
    input.maxLength = 80
    input.value = name.textContent ?? row.name
    input.autocomplete = 'off'
    label.append(caption, input)
    const note = el('p', 'account-note')
    note.setAttribute('role', 'status')
    const buttons = el('div', 'actions')
    const cancel = el('button', 'quiet')
    cancel.type = 'button'
    cancel.textContent = words.cancel
    const save = el('button', 'quiet')
    save.type = 'submit'
    save.textContent = words.save
    const close = () => {
      form.remove()
      open.hidden = false
    }
    cancel.onclick = close
    form.onsubmit = async event => {
      event.preventDefault()
      const wanted = input.value.trim()
      if (!wanted || wanted.length > 80) {
        note.textContent = words.refusals.name
        return
      }
      save.disabled = cancel.disabled = true
      note.textContent = words.saving
      const done = await renameRunner(this.deps.call, row.id, wanted)
      if (generation !== this.generation) return
      save.disabled = cancel.disabled = false
      if (!done.ok) {
        note.textContent = withPasskeyDetail(done.word, words.refusals[done.word] ?? words.refusals.unreachable)
        return
      }
      name.textContent = typeof done.body?.name === 'string' ? done.body.name : wanted
      status.textContent = words.done
      close()
    }
    buttons.append(cancel, save)
    form.append(label, note, buttons)
    open.hidden = true
    item.append(form)
    input.focus?.()
    input.select?.()
  }

  /// A runner's invitations (ov-1588): who is invited, each with Take Back,
  /// and a teammate to invite. Nothing here asks for a passkey: an invitation
  /// grants nothing, and taking one back only takes it away.
  private async invitations(words: InvitationWords, panel: HTMLElement, row: Row, generation: number, shown: () => boolean, said = ''): Promise<void> {
    const heading = el('h4')
    heading.textContent = row.inviteTitle ?? ''
    const lead = el('p')
    lead.textContent = words.lead
    const note = el('p', 'account-note')
    note.setAttribute('role', 'status')
    note.textContent = said || words.loading
    panel.replaceChildren(heading, lead, note)
    const listed = await runnerInvitations(this.deps.call, row.id)
    if (generation !== this.generation || !shown()) return
    if (!listed) {
      note.textContent = words.loadFailed
      return
    }
    note.textContent = said
    const again = (done: boolean, ok: string) => {
      if (generation !== this.generation || !shown()) return
      void this.invitations(words, panel, row, generation, shown, done ? ok : words.failed)
    }
    const name = (who: { email: string | null }) => who.email ?? words.unnamed

    if (!listed.invited.length) {
      const none = el('p')
      none.textContent = words.none
      panel.append(none)
    } else {
      const list = el('ul')
      for (const person of listed.invited) {
        const item = el('li')
        const text = el('div', 'account-row-words')
        const who = el('strong')
        who.textContent = name(person)
        const as = el('span')
        as.textContent = words.invitedAs[person.level]
        text.append(who, as)
        const back = el('button', 'quiet')
        back.type = 'button'
        back.textContent = words.takeBack
        back.setAttribute('aria-label', `${words.takeBack}: ${name(person)}`)
        back.onclick = async () => {
          back.disabled = true
          again(await takeBack(this.deps.call, row.id, person.user), words.takenBack)
        }
        item.append(text, back)
        list.append(item)
      }
      panel.append(list)
    }

    if (!listed.teammates.length) {
      const nobody = el('p')
      nobody.textContent = words.nobody
      panel.append(nobody)
      return
    }
    const form = el('div', 'account-invite')
    const who = picker(words.who, listed.teammates.map(t => [t.user, name(t)]))
    const level = picker(words.level, [['member', words.levels.member], ['viewer', words.levels.viewer]])
    const send = el('button', 'quiet')
    send.type = 'button'
    send.textContent = words.send
    send.onclick = async () => {
      send.disabled = true
      const chosen = level.select.value === 'viewer' ? 'viewer' : 'member'
      again(await invite(this.deps.call, row.id, who.select.value, chosen), words.sent)
    }
    form.append(who.label, level.label, send)
    panel.append(form)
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
      note.textContent = withPasskeyDetail(done.word, said(view, done.word, null))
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

/// A labeled choice, its first option chosen. Names are set as text.
function picker(title: string, options: [string, string][]): { label: HTMLLabelElement; select: HTMLSelectElement } {
  const label = el('label')
  const words = el('span')
  words.textContent = title
  const select = el('select')
  for (const [value, text] of options) {
    const option = el('option')
    option.value = value
    option.textContent = text
    select.append(option)
  }
  select.value = options[0]?.[0] ?? ''
  label.append(words, select)
  return { label, select }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, ...classes: string[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (classes.length) node.className = classes.join(' ')
  return node
}
