/// Connect a Runner (ov-1612; design reports/ov-1587.md): the person types the
/// code `farcooler runner connect` printed on the runner, sees which runner is
/// asking and from where, and presses Connect Runner. The runner then asks in
/// its own terminal before it finishes.
///
/// The code is only ever typed. This page never reads one from its address,
/// so a link can't carry one: a phished connect takes the victim going to this
/// page on purpose and typing eight letters a stranger gave them.
///
/// Connecting lets no browser in. That stays a command run on the runner (Let
/// This Browser In), and the page says so, and why, once it's done. A runner
/// the account already lists is said to be there, with the way to open it
/// (ov-1907).
///
/// The words are Rust's (crates/client `enroll_view`, R-112): this module asks
/// for them through the page's `say`, so it needs no wasm and a test loads it
/// bare.

import type { Say } from './say'

export type Call = (route: string, body: unknown) => Promise<{ status: number; body: any }>

/// What the relay says about a live code.
export interface Looked {
  name: string
  place: string | null
  createdAt: number
  /// The name and grant key the account already lists this runner under.
  inAccount: { name: string; grantKey: string | null } | null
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
  const mine = typeof b.inAccount?.name === 'string' ? { name: b.inAccount.name as string, grantKey: text(b.inAccount.grantKey) } : null
  return { ok: true, looked: { name: b.name, place: text(b.place), createdAt: b.createdAt, inAccount: mine } }
}

/// Connect Runner: the code is confirmed into this account, or why not.
export async function confirmCode(call: Call, code: string): Promise<{ ok: true } | { ok: false; why: Refused }> {
  const answer = await call('connect/confirm', { code }).catch(() => null)
  if (!answer) return { ok: false, why: 'offline' }
  return answer.status === 200 ? { ok: true } : { ok: false, why: refusal(answer.status) }
}

/// The command a person runs on the runner, for this build's CLI.
export const connectCommand = (cli: string) => `${cli} runner connect`

/// When and where the runner asked.
export function origin({ createdAt, place }: Looked, now: number): Say {
  return { say: 'connect_origin', created_at: createdAt, now, place }
}

export interface ConnectPage {
  $: <T extends HTMLElement = HTMLElement>(id: string) => T
  show: (screen: 'connect') => void
  call: Call
  cli: string
  now: () => number
  /// Let This Browser Into `runner`, where this browser's own command is.
  letIn: (runner: { name: string; grantKey: string | null }) => void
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
  const already = $('connect-already')
  // The page's own heading and field give way to the runner's, and come back.
  const head = (show: boolean) => {
    $('connect-title').hidden = !show
    $('connect-lead').hidden = !show
    form.hidden = !show
    already.hidden = show
  }
  const tell = (words: string) => {
    note.textContent = words
    note.hidden = words === ''
  }
  $('connect-command').textContent = connectCommand(cli)
  input.value = ''
  input.disabled = false
  $('connect-look').hidden = false
  head(true)
  asking.hidden = true
  done.hidden = true
  tell('')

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
    $('connect-origin').textContent = say(origin(looked, page.now()))
    $('connect-does').textContent = say({ say: 'connect_does', name: looked.name })
    const mine = looked.inAccount
    if (mine) {
      head(false)
      $('connect-already-title').textContent = say({ say: 'already_title', name: mine.name })
      $('connect-already-detail').textContent = say({ say: 'already_detail', name: mine.name })
      $('connect-already-hint').textContent = say({ say: 'already_hint', name: mine.name })
      const open = $<HTMLButtonElement>('connect-open')
      open.textContent = say({ say: 'open_here_runner', name: mine.name })
      open.onclick = () => page.letIn(mine)
      $<HTMLButtonElement>('connect-again').onclick = () => {
        head(true)
        submit.hidden = true
        asking.hidden = false
      }
    } else asking.hidden = false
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
      $<HTMLButtonElement>('connect-add').onclick = () => page.letIn({ name: mine?.name ?? name, grantKey: mine?.grantKey ?? null })
      done.hidden = false
    }
    $<HTMLButtonElement>('connect-cancel').onclick = () => connectScreen(page)
  }
  page.show('connect')
  input.focus()
}
