/// The Devices sheet (ov-1490): who can open the runner in front, removing
/// one, and approving a new browser or phone in person.
///
/// Both changes are signed with this browser's passkey, with the person
/// verified, and the runner decides what that signature may do
/// (crates/daemon `step_up`). Approving shows the new device's name and
/// passkey to compare, then a code both screens show; nothing the new device
/// is sent can open anything until its person matches that code.
///
/// Below the devices, the browsers' session keys on every runner connected now
/// (ov-1899), each with how long it has and a Revoke. Revoking asks for no
/// passkey: that browser only goes back to asking for its own.

import type { Granted } from './device'
import { say } from './say'

export interface DeviceRow {
  clientId: string
  label: string
  here: boolean
  /// The runners that admit it, when the sheet lists more than the front one.
  runners?: string[]
  /// When it last opened a connection to each runner that admits it (ms, 0 for none noted), by runner name (ov-1911).
  used?: Record<string, number>
  lastUsedAt?: number
}

/// One browser's session key on a runner (crates/web `session_key::Row`).
export interface SessionKeyRow {
  clientId: string
  fingerprint: string
  label: string
  expiresAt: number
  /// When it was enrolled and last signed in, ms; 0 for none noted (ov-1944).
  createdAt: number
  lastUsedAt: number
  /// The key this browser holds.
  here: boolean
}

export interface Asking {
  name: string
  fingerprint: string
}

/// One runner this browser is connected to, which it can change.
export interface LiveRunner {
  grant: Granted
  devices: () => Promise<DeviceRow[]>
  /// Adds the new browser to this runner; it reaches it through the relay.
  approve: (code: string) => Promise<void>
  remove: (clientId: string) => Promise<void>
  sessionKeys: () => Promise<SessionKeyRow[]>
  revokeKey: (row: SessionKeyRow) => Promise<void>
}

export interface DevicesDeps {
  /// The runner in front first, then every other one connected now.
  runners: () => LiveRunner[]
  /// Runners this browser has but isn't connected to, by name.
  offline: () => string[]
  /// crates/web `approvalAsking`; throws an Error with the ceremony's word.
  asking: (code: string) => Asking
  /// crates/web `sealApproval`.
  seal: (code: string, runners: Granted[]) => { sealed: string; compare: string; ceremony: string }
  post: (ceremony: string, sealed: string) => Promise<{ status: number; body: any }>
  failure: (error: Error & { code?: string; what?: string }, runner: string) => string
  scan: (video: HTMLVideoElement, found: (text: string) => boolean) => Promise<{ stop: () => void }>
}

export class DevicesSheet {
  private camera: { stop: () => void } | null = null
  private removing: string | null = null
  private asked = ''
  private busy = false
  private generation = 0

  constructor(private readonly dialog: HTMLDialogElement, private readonly $: <T extends HTMLElement = HTMLElement>(id: string) => T, private readonly deps: DevicesDeps) {
    this.$('devices-close').onclick = () => dialog.close()
    dialog.addEventListener('close', () => this.reset())
    this.$('device-scan').onclick = () => void this.scan()
    this.$('device-check').onclick = () => this.check(this.$<HTMLTextAreaElement>('device-code').value)
    this.$('device-approve').onclick = () => void this.approve()
    this.$<HTMLTextAreaElement>('device-code').oninput = () => this.forget()
    this.$('settings-devices').onclick = () => {
      this.$<HTMLDialogElement>('settings').close()
      this.open()
    }
  }

  open(): void {
    this.reset()
    const front = this.deps.runners()[0]
    const runner = front?.grant.label ?? null
    this.$('devices-title').textContent = say({ say: 'devices_title', runner })
    this.$('devices-detail').textContent = say({ say: 'devices_detail', runner })
    this.$('session-keys-detail').textContent = say({ say: 'session_keys_detail' })
    this.$('session-keys').hidden = true
    this.dialog.showModal()
    void this.list()
    void this.listKeys()
  }

  private reset(): void {
    this.generation++
    this.camera?.stop()
    this.camera = null
    this.removing = null
    this.$('device-video').hidden = true
    this.$<HTMLTextAreaElement>('device-code').value = ''
    this.forget()
    this.say('')
  }

  private forget(): void {
    this.asked = ''
    this.$('device-confirm').hidden = true
    this.$('device-compare').hidden = true
  }

  private say(words: string): void {
    const note = this.$('device-result')
    note.textContent = words
    note.hidden = !words
  }

  private async list(): Promise<void> {
    const mine = this.generation
    const list = this.$('devices-list')
    const all = this.deps.runners()
    const front = all[0]
    if (!front) {
      list.replaceChildren()
      this.say(say({ say: 'no_runner_to_list' }))
      return
    }
    let rows: DeviceRow[]
    try {
      // Every connected runner's list, each device once with the runners that
      // admit it, so a stale passkey is seen on every runner it opens (ov-1911).
      const merged = new Map<string, DeviceRow>()
      for (const runner of all) {
        const mine = runner === front ? await runner.devices() : await runner.devices().catch(() => [])
        for (const row of mine) {
          const held = merged.get(row.clientId)
          const used = { [runner.grant.label]: row.lastUsedAt ?? 0 }
          if (held) {
            held.runners?.push(runner.grant.label)
            Object.assign(held.used ?? {}, used)
          } else merged.set(row.clientId, { ...row, runners: [runner.grant.label], used })
        }
      }
      rows = [...merged.values()]
    } catch (error) {
      if (mine === this.generation) this.say(this.deps.failure(error as Error, front.grant.label))
      return
    }
    if (mine !== this.generation) return
    list.replaceChildren(
      ...rows.map(row => {
        const item = document.createElement('li')
        const name = document.createElement('span')
        name.textContent = row.here ? say({ say: 'this_browser_row', label: row.label }) : row.label
        item.append(name)
        if (row.runners && all.length > 1) {
          const where = document.createElement('small')
          where.textContent = ` · ${row.runners.join(', ')}`
          item.append(where)
        }
        // When it last signed in on each runner, so a passkey nothing uses is seen as stale.
        const now = Date.now()
        for (const [runnerName, at] of Object.entries(row.used ?? {})) {
          const used = document.createElement('small')
          used.className = 'device-used'
          used.textContent = ` · ${all.length > 1 ? `${runnerName}: ` : ''}${say({ say: 'device_used', at, now })}`
          item.append(used)
        }
        if (!row.here) {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = this.removing === row.clientId ? 'danger' : 'quiet'
          const confirming = this.removing === row.clientId
          button.textContent = say({ say: 'remove_button', confirming })
          button.setAttribute('aria-label', say({ say: 'remove_label', confirming, device: row.label }))
          button.onclick = () => {
            if (this.removing !== row.clientId) {
              this.removing = row.clientId
              void this.list()
              return
            }
            void this.remove(row)
          }
          item.append(button)
        }
        return item
      }),
    )
  }

  /// Each browser's session key on each runner connected now. One that can't
  /// be read is left out: its devices above say what is wrong with it.
  private async listKeys(): Promise<void> {
    const mine = this.generation
    const listed = await Promise.all(this.deps.runners().map(async runner => {
      const rows = await runner.sessionKeys().catch(() => [])
      return rows.map(row => ({ runner, row }))
    }))
    if (mine !== this.generation) return
    const keys = listed.flat()
    this.$('session-keys').hidden = !keys.length
    this.$('session-keys-list').replaceChildren(
      ...keys.map(({ runner, row }) => {
        const item = document.createElement('li')
        const name = document.createElement('span')
        const label = row.here ? say({ say: 'this_browser_row', label: row.label }) : row.label
        name.textContent = say({ say: 'session_key_row', label, runner: runner.grant.label, created_at: row.createdAt, last_used_at: row.lastUsedAt, expires_at: row.expiresAt, now: Date.now() })
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'quiet'
        button.textContent = say({ say: 'revoke_button' })
        button.setAttribute('aria-label', say({ say: 'revoke_label', device: row.label, runner: runner.grant.label }))
        button.onclick = () => void this.revokeKey(runner, row)
        item.append(name, button)
        return item
      }),
    )
  }

  private async revokeKey(runner: LiveRunner, row: SessionKeyRow): Promise<void> {
    if (this.busy) return
    this.busy = true
    try {
      await runner.revokeKey(row)
      this.say(say({ say: 'revoked', device: row.label, runner: runner.grant.label }))
    } catch (error) {
      this.say(this.deps.failure(error as Error, runner.grant.label))
    } finally {
      this.busy = false
    }
    await this.listKeys()
  }

  /// Off every runner connected now that knows it. The ones that aren't
  /// connected are named: they keep letting it in until it's removed there.
  private async remove(row: DeviceRow): Promise<void> {
    if (this.busy) return
    this.busy = true
    const done: string[] = []
    const failed: string[] = []
    try {
      for (const runner of this.deps.runners()) {
        try {
          if (!(await runner.devices()).some(d => d.clientId === row.clientId)) continue
          this.say(say({ say: 'removing', device: row.label, runner: runner.grant.label }))
          await runner.remove(row.clientId)
          done.push(runner.grant.label)
        } catch (error) {
          failed.push(this.deps.failure(error as Error, runner.grant.label))
        }
      }
    } finally {
      this.busy = false
      this.removing = null
    }
    this.say(say({ say: 'removed', device: row.label, done, failed, offline: this.deps.offline() }))
    await Promise.all([this.list(), this.listKeys()])
  }

  private async scan(): Promise<void> {
    const video = this.$<HTMLVideoElement>('device-video')
    this.camera?.stop()
    this.forget()
    video.hidden = false
    try {
      this.camera = await this.deps.scan(video, text => {
        if (!text.trimStart().startsWith('{')) return false
        this.$<HTMLTextAreaElement>('device-code').value = text
        video.hidden = true
        this.check(text)
        return true
      })
    } catch {
      video.hidden = true
      this.say(say({ say: 'no_camera' }))
    }
  }

  /// Show what the code asks for, with the runners to choose.
  private check(code: string): void {
    this.forget()
    let asking: Asking
    try {
      asking = this.deps.asking(code.trim())
    } catch (error) {
      this.say(say({ say: 'code_refused', word: (error as Error).message }))
      return
    }
    const runners = this.deps.runners()
    if (!runners.length) {
      this.say(say({ say: 'connect_first' }))
      return
    }
    this.say('')
    this.asked = code.trim()
    this.$('device-asking').textContent = say({ say: 'asking', name: asking.name })
    this.$('device-fingerprint').textContent = asking.fingerprint
    const choices = this.$('device-runners')
    choices.replaceChildren(
      ...runners.map(runner => {
        const label = document.createElement('label')
        const box = document.createElement('input')
        box.type = 'checkbox'
        box.value = runner.grant.id
        box.checked = true
        label.append(box, ` ${runner.grant.label}`)
        return label
      }),
    )
    const offline = this.deps.offline()
    if (offline.length) {
      const note = document.createElement('p')
      note.textContent = say({ say: 'not_connected', runners: offline })
      choices.append(note)
    }
    this.$('device-confirm').hidden = false
    // What to compare, and Approve, are below the fold on a phone.
    this.$('device-confirm').scrollIntoView({ block: 'nearest' })
  }

  private async approve(): Promise<void> {
    const code = this.asked
    if (!code || this.busy) return
    const chosen = new Set([...this.$('device-runners').querySelectorAll<HTMLInputElement>('input:checked')].map(box => box.value))
    const runners = this.deps.runners().filter(r => chosen.has(r.grant.id))
    if (!runners.length) {
      this.say(say({ say: 'choose_runner' }))
      return
    }
    this.busy = true
    const mine = this.generation
    const granted: Granted[] = []
    const failed: string[] = []
    try {
      for (const runner of runners) {
        this.say(say({ say: 'adding', runner: runner.grant.label }))
        try {
          await runner.approve(code)
          granted.push({ ...runner.grant, token: '', why: '', cause: '' })
        } catch (error) {
          failed.push(this.deps.failure(error as Error, runner.grant.label))
        }
        if (mine !== this.generation) return
      }
      if (!granted.length) {
        this.say(failed.join(' '))
        return
      }
      const reply = this.deps.seal(code, granted)
      const posted = await this.deps.post(reply.ceremony, reply.sealed).catch(() => null)
      if (posted?.status !== 200) {
        this.say(say({ say: 'reply_not_sent' }))
        return
      }
      this.$('device-confirm').hidden = true
      this.asked = ''
      this.$('device-compare').textContent = reply.compare
      this.$('device-compare').hidden = false
      this.say(say({ say: 'check_code', failed }))
      await this.list()
      if (mine === this.generation) this.$('device-compare').scrollIntoView({ block: 'center' })
    } finally {
      this.busy = false
    }
  }
}
