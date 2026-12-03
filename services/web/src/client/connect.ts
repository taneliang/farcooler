/// Connect a Runner (ov-1612; design reports/ov-1587.md): the person types the
/// code `farcooler runner connect` printed on the runner, sees which runner is
/// asking and from where, and presses Connect Runner. The runner then asks in
/// its own terminal before it finishes.
///
/// The code is only ever typed. This page never reads one from its address,
/// so a link can't carry one: a phished connect takes the victim going to this
/// page on purpose and typing eight letters a stranger gave them.
///
/// Connecting lets no browser in. Adding this browser stays a command run on
/// the runner (Add Runner's), and the page says so, and why, once it's done.
///
/// The words are Rust's (crates/client `enroll_view`, R-112): this module asks
/// for them through the page's `say`, so it needs no wasm and a test loads it
/// bare.

import type { Say } from './say'

export type Call = (route: string, body: unknown) => Promise<{ status: number; body: any }>

/// What the relay says about a live code, plus `here`, this browser's own
/// country as the Worker read it (services/web/src/api.ts).
export interface Looked {
  name: string
  place: string | null
  country: string | null
  createdAt: number
  here: string | null
}

export type Refused = 'wrong' | 'limited' | 'offline'

const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'

/// A typed code as the relay takes it, `XXXX-XXXX`: any case, with or without
/// the dash or spaces. Null for anything that can't be one, which is never
/// sent, so a slip of the finger doesn't count against the person's tries.
export function typedCode(input: string): string | null {
  const letters = input.toUpperCase().replace(/[\s-]/g, '')
  if (letters.length !== 8 || ![...letters].every(c => ALPHABET.includes(c))) return null
  return `${letters.slice(0, 4)}-${letters.slice(4)}`
}

function refusal(status: number): Refused {
  if (status === 429) return 'limited'
  if (status === 404 || status === 400) return 'wrong'
  return 'offline'
}

/// The runner a live code belongs to, or why not.
export async function lookCode(call: Call, code: string): Promise<{ ok: true; looked: Looked } | { ok: false; why: Refused }> {
  const answer = await call('connect/look', { code }).catch(() => null)
  if (!answer) return { ok: false, why: 'offline' }
  if (answer.status !== 200) return { ok: false, why: refusal(answer.status) }
  const b = answer.body ?? {}
  if (typeof b.name !== 'string' || typeof b.createdAt !== 'number') return { ok: false, why: 'offline' }
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return { ok: true, looked: { name: b.name, place: text(b.place), country: text(b.country), createdAt: b.createdAt, here: text(b.here) } }
}

/// Connect Runner: the code is confirmed into this account, or why not.
export async function confirmCode(call: Call, code: string): Promise<{ ok: true } | { ok: false; why: Refused }> {
  const answer = await call('connect/confirm', { code }).catch(() => null)
  if (!answer) return { ok: false, why: 'offline' }
  return answer.status === 200 ? { ok: true } : { ok: false, why: refusal(answer.status) }
}

/// The command a person runs on the runner, for this build's CLI.
export const connectCommand = (cli: string) => `${cli} runner connect`

/// When and where the runner asked. A warning when it asked from another
/// country than this browser is in: that is what a phished code looks like.
export function origin(looked: Looked, now: number): { say: Say; warn: boolean } {
  const warn = !!(looked.here && looked.country && looked.here !== looked.country)
  const { createdAt, place, here, country } = looked
  return { say: { say: 'connect_origin', created_at: createdAt, now, place, here, country, warn }, warn }
}

export interface ConnectPage {
  $: <T extends HTMLElement = HTMLElement>(id: string) => T
  show: (screen: 'connect') => void
  call: Call
  cli: string
  now: () => number
  /// Add Runner, where this browser's own command is.
  addBrowser: () => void
  /// Back to where the person came from; null on a page opened at /connect.
  back: (() => void) | null
  /// crates/client `enroll_view`'s words (./say).
  say: (what: Say) => string
}

/// Show Connect a Runner, empty: the code field is never filled from anywhere.
export function connectScreen(page: ConnectPage): void {
  const { $, call, cli, say } = page
  const refused = (word: Refused) => say({ say: 'connect_refused', word, command: connectCommand(cli) })
  const form = $<HTMLFormElement>('connect-form')
  const input = $<HTMLInputElement>('connect-code')
  const asking = $('connect-asking')
  const done = $('connect-done')
  const note = $('connect-note')
  const tell = (words: string) => {
    note.textContent = words
    note.hidden = words === ''
  }
  $('connect-command').textContent = connectCommand(cli)
  input.value = ''
  input.disabled = false
  $('connect-look').hidden = false
  form.hidden = false
  asking.hidden = true
  done.hidden = true
  tell('')
  const back = $<HTMLButtonElement>('connect-back')
  back.hidden = !page.back
  back.onclick = () => page.back?.()

  let code = ''
  form.onsubmit = async event => {
    event.preventDefault()
    const typed = typedCode(input.value)
    if (!typed) return tell(say({ say: 'connect_malformed' }))
    tell('')
    const submit = $<HTMLButtonElement>('connect-look')
    submit.disabled = true
    const answer = await lookCode(call, typed)
    submit.disabled = false
    if (!answer.ok) return tell(refused(answer.why))
    code = typed
    const { looked } = answer
    input.value = typed
    input.disabled = true
    submit.hidden = true
    $('connect-name').textContent = say({ say: 'connect_title', name: looked.name })
    const asked = origin(looked, page.now())
    const line = $('connect-origin')
    line.textContent = say(asked.say)
    line.classList.toggle('warn', asked.warn)
    $('connect-does').textContent = say({ say: 'connect_does', name: looked.name })
    asking.hidden = false
    const confirm = $<HTMLButtonElement>('connect-confirm')
    confirm.disabled = false
    confirm.onclick = async () => {
      confirm.disabled = true
      const confirmed = await confirmCode(call, code)
      if (!confirmed.ok) {
        confirm.disabled = false
        return tell(refused(confirmed.why))
      }
      tell('')
      form.hidden = true
      asking.hidden = true
      const { name } = looked
      $('connect-done-title').textContent = say({ say: 'connect_answer_title', name })
      $('connect-done-detail').textContent = say({ say: 'connect_answer_detail', name })
      $('connect-add-browser').textContent = say({ say: 'connect_add_browser', name })
      $<HTMLButtonElement>('connect-add').onclick = () => page.addBrowser()
      done.hidden = false
    }
    $<HTMLButtonElement>('connect-cancel').onclick = () => connectScreen(page)
  }
  page.show('connect')
  input.focus()
}
