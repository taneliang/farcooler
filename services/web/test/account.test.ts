import { afterEach, describe, expect, it, vi } from 'vitest'

import fixture from '../../../crates/client/src/testdata/account-view.json'
import { accountLink, AccountSheet, change, fingerprintOf, said, type AccountView, type Answer, type ChangeDeps } from '../src/client/account'

// The Account sheet (ov-1549). The relay decides every change
// (services/relay/test/account-web.test.ts), and crates/client
// `account_view` words the sheet, its fixture made by its own test. These
// hold the page to asking for a verified passkey before each change, showing
// the relay's refusal in the view's plain words, and offering a Member no
// Remove for a runner they can't remove.

const view = fixture as unknown as AccountView
const KEY = 'sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNh farcooler-web'
const LONG = 'Kim’s extremely long-named Chromebook Pro on the third floor of the studio by the window'

class Element {
  children: Element[] = []
  parent?: Element
  textContent = ''
  className = ''
  id = ''
  type = ''
  hidden = false
  disabled = false
  open = false
  attributes: Record<string, string> = {}
  onclick?: () => Promise<void> | void
  constructor(readonly tag = 'div') {}
  append(...nodes: Element[]) {
    for (const node of nodes) {
      node.parent = this
      this.children.push(node)
    }
  }
  replaceChildren(...nodes: Element[]) {
    this.children = []
    this.append(...nodes)
  }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this) }
  setAttribute(name: string, value: string) { this.attributes[name] = value }
  addEventListener() {}
  showModal() { this.open = true }
  close() { this.open = false }
  /// Every node under this one, depth first.
  all(): Element[] { return this.children.flatMap(c => [c, ...c.all()]) }
  find(text: string): Element | undefined { return this.all().find(n => n.textContent === text) }
  text(): string { return [this.textContent, ...this.children.map(c => c.text())].filter(Boolean).join(' | ') }
}

afterEach(() => vi.unstubAllGlobals())

/// A relay that mints a challenge and answers each change as `answers` says.
function deps(answers: Record<string, Answer> = {}, sign: ChangeDeps['sign'] = async () => signed) {
  const calls: { route: string; body: any }[] = []
  const signedData: string[] = []
  const d: ChangeDeps = {
    call: async (route, body) => {
      calls.push({ route, body })
      if (route === 'directory/devices/challenge') return { status: 200, body: { challenge: 'c'.repeat(64) } }
      if (route === 'account/web/overview') return { status: 200, body: { the: 'overview' } }
      return answers[route] ?? { status: 200, body: { ok: true } }
    },
    sign: async data => {
      signedData.push(new TextDecoder().decode(data))
      return await sign(data)
    },
    data: (account, challenge, keyLine, action, subject) => new TextEncoder().encode(`${account}|${challenge}|${keyLine}|${action}|${subject}`),
    proof: (_a, _c, _k, action, subject) => `proof of ${action} ${subject}`,
  }
  return { d, calls, signedData }
}
const signed = { authenticatorData: new ArrayBuffer(1), clientDataJSON: new ArrayBuffer(1), signature: new ArrayBuffer(1) }
const who = { account: 'user_KIM', keyLine: KEY }

describe('making a change', () => {
  it('asks the passkey to sign that change, then sends it with its proof', async () => {
    const { d, calls, signedData } = deps()
    expect(await change(d, who, 'remove-install', 'installs/remove', { install: 'i-1' }, 'i-1')).toEqual({ ok: true, body: { ok: true } })
    expect(signedData).toEqual([`user_KIM|${'c'.repeat(64)}|sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNh|remove-install|i-1`])
    expect(calls.at(-1)).toEqual({
      route: 'account/web/installs/remove',
      body: { install: 'i-1', challenge: 'c'.repeat(64), keyA: 'sk-ecdsa-sha2-nistp256@openssh.com AAAAInNrLWVjZHNh', proof: 'proof of remove-install i-1' },
    })
  })

  it('sends nothing when the person declines the passkey', async () => {
    const { d, calls } = deps({}, async () => { throw new Error('declined') })
    expect(await change(d, who, 'sign-out-everywhere', 'signout-all', {}, null)).toEqual({ ok: false, word: 'declined' })
    expect(calls.map(c => c.route)).toEqual(['directory/devices/challenge'])
  })

  it('carries the relay’s word back', async () => {
    for (const [status, error, word] of [[403, 'unconfirmed', 'unconfirmed'], [403, 'not_admin', 'not_admin'], [403, 'proof', 'proof'], [403, 'challenge', 'challenge'], [404, 'not found', 'gone'], [401, 'unauthorized', 'signed_out'], [502, 'unreachable', 'unreachable']] as const) {
      const { d } = deps({ 'account/web/runners/remove': { status, body: { error } } })
      expect(await change(d, who, 'remove-runner', 'runners/remove', { runner: 'r-team' }, 'r-team'), error).toEqual({ ok: false, word })
    }
  })

  it('says every refusal in the view’s plain words, and a Member’s in their row’s', () => {
    const team = view.sections[2].rows[1]
    expect(said(view, 'not_admin', team)).toBe('Only an admin of Acme can remove this runner.')
    expect(said(view, 'unconfirmed', null)).toContain('isn’t one of your account’s devices any more')
    expect(said(view, 'internal', null)).toBe(view.refusals.unreachable)
  })

  it('finds this browser by its key, as the relay prints the fingerprint', async () => {
    const blob = btoa('a passkey blob')
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('a passkey blob')))
    expect(await fingerprintOf(`sk-ecdsa-sha2-nistp256@openssh.com ${blob} farcooler-web`)).toBe(`SHA256:${btoa(String.fromCharCode(...digest)).replace(/=+$/, '')}`)
    expect(await fingerprintOf('')).toBeNull()
  })
})

describe('the sheet', () => {
  async function opened(answers: Record<string, Answer> = {}, sign?: ChangeDeps['sign'], marked?: string) {
    vi.stubGlobal('document', { createElement: (tag: string) => new Element(tag) })
    const dialog = new Element('dialog')
    const { d, calls } = deps(answers, sign)
    const signedOut = vi.fn()
    const presented: [string, string][] = []
    const present = (overview: string, here: string) => {
      presented.push([overview, here])
      return view
    }
    const sheet = new AccountSheet(dialog as unknown as HTMLDialogElement, { ...d, present, who: () => who, signedOut })
    await sheet.open(marked)
    return { dialog, calls, signedOut, presented }
  }

  it('hands the relay’s overview and this browser’s fingerprint to the shared view', async () => {
    const { presented } = await opened()
    expect(presented[0]).toEqual(['null', ''])
    expect(presented[1]).toEqual([JSON.stringify({ the: 'overview' }), await fingerprintOf(KEY)])
  })

  // ov-1611: the connect email's link names one runner.
  it('marks the runner the link named, and no other', async () => {
    const { dialog } = await opened({}, undefined, 'r-own')
    expect(dialog.all().filter(n => n.className === 'account-marked')).toEqual([dialog.find('Studio')!.parent!.parent!])
    expect((await opened()).dialog.all().some(n => n.className === 'account-marked')).toBe(false)
  })

  it('reads the link’s path, and nothing else', () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
    expect(accountLink('/account')).toEqual({})
    expect(accountLink(`/account/${id}`)).toEqual({ runner: id })
    for (const path of ['/', '/connect', '/account/x', `/account/${id}/x`]) expect(accountLink(path), path).toBeNull()
  })

  it('lists everything, long names whole, and no Remove for a runner a Member can’t remove', async () => {
    const { dialog } = await opened()
    expect(dialog.open).toBe(true)
    expect(dialog.find('Signed in as kim@example.com')).toBeDefined()
    expect(dialog.find(LONG)).toBeDefined()
    expect(dialog.find('This browser')).toBeDefined()
    const team = dialog.find('Build farm')!.parent!.parent!
    expect(team.text()).toContain('Only an admin of Acme can remove this runner.')
    // No Remove; the relay says this account may invite to it (ov-1588).
    expect(team.all().filter(n => n.tag === 'button').map(b => b.textContent)).toEqual(['Invite'])
    const own = dialog.find('Studio')!.parent!.parent!
    expect(own.all().filter(n => n.tag === 'button').map(b => b.textContent)).toEqual(['Rename', 'Remove'])
  })

  // ov-1719: which machine a runner row is, and renaming it in place.
  it('says which machine a runner is: its host name and install id', async () => {
    const { dialog } = await opened()
    expect(dialog.find('Studio')!.parent!.text()).toContain('On studio.local · Install 3f9a21c0')
  })

  it('renames a runner in place, with no passkey, and shows the new name', async () => {
    const { dialog, calls } = await opened({ 'account/web/runners/rename': { status: 200, body: { ok: true, name: 'Studio Mini' } } })
    const row = dialog.find('Studio')!.parent!.parent!
    await row.find('Rename')!.onclick!()
    const form = row.all().find(n => n.className === 'account-rename')! as any
    const input = form.all().find((n: Element) => n.tag === 'input')
    expect(input.value).toBe('Studio')
    input.value = '  Studio Mini '
    await form.onsubmit({ preventDefault() {} })
    expect(calls.at(-1)).toEqual({ route: 'account/web/runners/rename', body: { runner: 'r-own', name: 'Studio Mini' } })
    expect(calls.some(c => c.route === 'directory/devices/challenge')).toBe(false)
    expect(dialog.find('Studio Mini')).toBeDefined()
    expect(row.all().some(n => n.className === 'account-rename')).toBe(false)
    expect(dialog.text()).toContain('Renamed.')
  })

  it('keeps the field open and says why when the team already has that name', async () => {
    const { dialog } = await opened({ 'account/web/runners/rename': { status: 409, body: { error: 'name_taken' } } })
    const row = dialog.find('Studio')!.parent!.parent!
    await row.find('Rename')!.onclick!()
    const form = row.all().find(n => n.className === 'account-rename')! as any
    form.all().find((n: Element) => n.tag === 'input').value = 'Build farm'
    await form.onsubmit({ preventDefault() {} })
    expect(form.text()).toContain('Another runner in this team already has that name.')
    expect(dialog.find('Studio')).toBeDefined()
  })

  it('asks for a name before sending an empty one', async () => {
    const { dialog, calls } = await opened()
    const row = dialog.find('Studio')!.parent!.parent!
    await row.find('Rename')!.onclick!()
    const form = row.all().find(n => n.className === 'account-rename')! as any
    form.all().find((n: Element) => n.tag === 'input').value = '   '
    await form.onsubmit({ preventDefault() {} })
    expect(calls.some(c => c.route === 'account/web/runners/rename')).toBe(false)
    expect(form.text()).toContain('Enter a name')
  })

  it('confirms in the row, then removes only after the passkey and the relay agree', async () => {
    const { dialog, calls } = await opened({ 'account/web/installs/remove': { status: 403, body: { error: 'unconfirmed' } } })
    const row = dialog.find('Kim’s iPhone')!.parent!.parent!
    await row.find('Remove')!.onclick!()
    expect(calls.some(c => c.route === 'account/web/installs/remove')).toBe(false)
    const confirm = row.all().find(n => n.className === 'account-confirm')!
    expect(confirm.text()).toContain('It stops getting notifications from this account.')
    const yes = confirm.all().find(n => n.textContent === 'Remove')!
    await yes.onclick!()
    // Refused: the row stays, and says why.
    expect(dialog.text()).toContain('This browser’s passkey isn’t one of your account’s devices any more')
    expect(dialog.find('Kim’s iPhone')).toBeDefined()
    expect(yes.disabled).toBe(false)
  })

  it('takes the row away once the change is made', async () => {
    const { dialog, calls } = await opened()
    const row = dialog.find('Studio')!.parent!.parent!
    await row.find('Remove')!.onclick!()
    await row.all().find(n => n.className === 'account-confirm')!.all().find(n => n.textContent === 'Remove')!.onclick!()
    expect(calls.at(-1)!.route).toBe('account/web/runners/remove')
    expect(calls.at(-1)!.body.runner).toBe('r-own')
    expect(dialog.find('Studio')).toBeUndefined()
    expect(dialog.text()).toContain('Removed “Studio”.')
  })

  it('removes an older pairing by its pairing id', async () => {
    const { dialog, calls } = await opened()
    const row = dialog.find('Old Mac mini')!.parent!.parent!
    await row.find('Remove')!.onclick!()
    await row.all().find(n => n.className === 'account-confirm')!.all().find(n => n.textContent === 'Remove')!.onclick!()
    expect(calls.at(-1)!.body).toMatchObject({ pairing: 'p-1', proof: 'proof of remove-pairing p-1' })
  })

  it('ends every session after the passkey, and then leaves this signed-out page', async () => {
    const { dialog, calls, signedOut } = await opened()
    await dialog.all().find(n => n.tag === 'button' && n.textContent === view.everywhere.button)!.onclick!()
    expect(calls.at(-1)!.route).toBe('account/web/signout-all')
    expect(calls.at(-1)!.body.proof).toBe('proof of sign-out-everywhere ')
    expect(signedOut).toHaveBeenCalledOnce()
    expect(dialog.text()).toContain(view.everywhere.done)
  })

  describe('invitations to a runner (ov-1588)', () => {
    const listed = {
      status: 200,
      body: {
        invitations: [{ user: 'carol', email: 'carol@example.com', level: 'viewer', invitedAt: 1, invitedBy: 'kim@example.com' }],
        teammates: [{ user: 'dave', email: LONG }, { user: 'erin', email: null }],
      },
    }
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)) }
    async function panel(answers: Record<string, Answer> = { 'directory/runners/invitations/list': listed }) {
      const got = await opened(answers)
      const row = got.dialog.find('Build farm')!.parent!.parent!
      await row.find('Invite')!.onclick!()
      await settle()
      return { ...got, row, panel: () => row.all().find(n => n.className === 'account-invitations') }
    }

    it('is offered only on a runner the relay says this account may invite to', async () => {
      const { dialog } = await opened()
      expect(dialog.all().filter(n => n.textContent === 'Invite').length).toBe(1)
      expect(dialog.find('Studio')!.parent!.parent!.find('Invite')).toBeUndefined()
    })

    it('lists who is invited and who could be, saying it lets no one in by itself', async () => {
      const { panel: shown, calls } = await panel()
      const text = shown()!.text()
      expect(text).toContain('Invitations to Build farm')
      expect(text).toContain('doesn’t let them in by itself')
      expect(text).toContain('carol@example.com | Invited as a Viewer')
      // Long names whole, and someone with no email named plainly.
      const options = shown()!.all().filter(n => n.tag === 'option').map(n => n.textContent)
      expect(options).toEqual([LONG, 'A teammate', 'Member', 'Viewer'])
      expect(calls.filter(c => c.route === 'directory/runners/invitations/list').map(c => c.body)).toEqual([{ runner: 'r-team' }])
    })

    it('invites the chosen teammate at the chosen level, with no passkey, and lists it again', async () => {
      const { panel: shown, calls } = await panel()
      const selects = shown()!.all().filter(n => n.tag === 'select') as any[]
      selects[1].value = 'viewer'
      await shown()!.find('Send Invitation')!.onclick!()
      await settle()
      expect(calls.find(c => c.route === 'directory/runners/invitations/create')!.body).toEqual({ runner: 'r-team', user: 'dave', level: 'viewer' })
      expect(calls.some(c => c.route === 'directory/devices/challenge')).toBe(false)
      expect(shown()!.text()).toContain('Invited. They’ll see how to get on this runner')
      expect(calls.filter(c => c.route === 'directory/runners/invitations/list').length).toBe(2)
    })

    it('takes one back at once, and says so', async () => {
      const { panel: shown, calls } = await panel()
      await shown()!.find('Take Back')!.onclick!()
      await settle()
      expect(calls.find(c => c.route === 'directory/runners/invitations/remove')!.body).toEqual({ runner: 'r-team', user: 'carol' })
      expect(shown()!.text()).toContain('Invitation taken back.')
    })

    it('says so when the list can’t be read or a change fails, rather than showing an empty list', async () => {
      const failed = await panel({ 'directory/runners/invitations/list': { status: 502, body: {} } })
      expect(failed.panel()!.text()).toContain(view.invitations.loadFailed)
      expect(failed.panel()!.text()).not.toContain(view.invitations.none)

      const refused = await panel({ 'directory/runners/invitations/list': listed, 'directory/runners/invitations/create': { status: 403, body: { error: 'forbidden' } } })
      await refused.panel()!.find('Send Invitation')!.onclick!()
      await settle()
      expect(refused.panel()!.text()).toContain(view.invitations.failed)
    })

    it('closes on a second press', async () => {
      const { row, panel: shown } = await panel()
      expect(shown()).toBeDefined()
      await row.find('Invite')!.onclick!()
      expect(shown()).toBeUndefined()
    })
  })

  it('stays signed in when the passkey is declined', async () => {
    const { dialog, calls, signedOut } = await opened({}, async () => { throw new Error('declined') })
    await dialog.all().find(n => n.tag === 'button' && n.textContent === view.everywhere.button)!.onclick!()
    expect(calls.some(c => c.route === 'account/web/signout-all')).toBe(false)
    expect(signedOut).not.toHaveBeenCalled()
    expect(dialog.text()).toContain(view.refusals.declined)
  })
})
