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
/// Plain words, so this module needs no wasm and a test loads it bare.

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
export function originWords(looked: Looked, now: number): { text: string; warn: boolean } {
  const minutes = Math.max(0, Math.floor((now - looked.createdAt) / 60_000))
  const when = minutes < 1 ? 'just now' : `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const where = looked.place ? ` from ${looked.place}` : ''
  const warn = !!(looked.here && looked.country && looked.here !== looked.country)
  const text = `Requested ${when}${where}.`
  return warn
    ? { text: `${text} You’re in ${looked.here}, not ${looked.country}. If you didn’t run the command on a computer there yourself, don’t connect it.`, warn }
    : { text, warn }
}

/// What connecting lets the runner do, said before the button.
export function doesWords(name: string): string {
  return `${name} will be able to send notifications to your phone and this browser, and will show in your runners. Only connect a runner you started connecting yourself, in the last few minutes.`
}

export function refusedWords(why: Refused, cli: string): string {
  switch (why) {
    case 'wrong':
      return `That code didn’t work. It may have expired or been used. Run \`${connectCommand(cli)}\` again for a new one.`
    case 'limited':
      return 'That’s too many tries for now. Check the code on the runner, then try again later.'
    case 'offline':
      return 'Far Cooler couldn’t reach the relay. Check your connection, then try again.'
  }
}

/// Once confirmed: the y the runner is waiting for.
export function answerWords(name: string): { title: string; detail: string } {
  return {
    title: `Now answer y on ${name}`,
    detail: `${name}’s terminal asks whether to connect to your account. Type y there to finish.`,
  }
}

/// How to add this browser, and why it's a step of its own.
export function addBrowserWords(name: string): string {
  return `Connecting puts ${name} in your account, but it doesn’t let any browser in. Only a command run on the runner itself can, so someone who gets into your account still can’t reach it. To open it here, select Add This Browser and run the command it shows on the runner.`
}

/// A typed code that can't be one.
export const MALFORMED = 'Type the 8 letters the runner shows, like WDJB-MJHT.'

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
}

/// Show Connect a Runner, empty: the code field is never filled from anywhere.
export function connectScreen(page: ConnectPage): void {
  const { $, call, cli } = page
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
    if (!typed) return tell(MALFORMED)
    tell('')
    const submit = $<HTMLButtonElement>('connect-look')
    submit.disabled = true
    const answer = await lookCode(call, typed)
    submit.disabled = false
    if (!answer.ok) return tell(refusedWords(answer.why, cli))
    code = typed
    const { looked } = answer
    input.value = typed
    input.disabled = true
    submit.hidden = true
    $('connect-name').textContent = `Connect ${looked.name}?`
    const origin = originWords(looked, page.now())
    const line = $('connect-origin')
    line.textContent = origin.text
    line.classList.toggle('warn', origin.warn)
    $('connect-does').textContent = doesWords(looked.name)
    asking.hidden = false
    const confirm = $<HTMLButtonElement>('connect-confirm')
    confirm.disabled = false
    confirm.onclick = async () => {
      confirm.disabled = true
      const confirmed = await confirmCode(call, code)
      if (!confirmed.ok) {
        confirm.disabled = false
        return tell(refusedWords(confirmed.why, cli))
      }
      tell('')
      form.hidden = true
      asking.hidden = true
      const words = answerWords(looked.name)
      $('connect-done-title').textContent = words.title
      $('connect-done-detail').textContent = words.detail
      $('connect-add-browser').textContent = addBrowserWords(looked.name)
      $<HTMLButtonElement>('connect-add').onclick = () => page.addBrowser()
      done.hidden = false
    }
    $<HTMLButtonElement>('connect-cancel').onclick = () => connectScreen(page)
  }
  page.show('connect')
  input.focus()
}
