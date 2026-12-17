/// The connect screen's runners (ov-1873): every runner of the account, each
/// with whether it answers, so a dead one is never the only way in. Those this
/// browser opens have a Connect button, whatever the check says, since the
/// check may be out of date; the rest lead to their own Set Up (ov-1907).
///
/// It stands under the page's status screen (app.ts `status`), which closes it
/// whenever it says something else.

import { drawUnenrolled, type Unenrolled } from './add-runner'
import { unreachable } from './copy'
import type { Granted } from './device'
import type { NamedRunner } from './readable-links'
import { say } from './say'

export type Answer = 'yes' | 'no' | 'unlisted' | 'checking' | 'unchecked'

type Find = <T extends HTMLElement = HTMLElement>(id: string) => T

export interface ChoiceDeps {
  /// The runners this browser was given.
  runners: Granted[]
  /// The one the screen is about: it has the screen's own button, not a
  /// second one here. Null when the screen offers none.
  lead: Granted | null
  /// Why connecting to `lead` just failed, when it did: it is asked
  /// again only if that doesn't say whether it answers.
  failed?: string
  /// One look (runner-dial.ts `look`): resolves when a grant's runner answers.
  look: (grant: Granted) => Promise<void>
  /// The account's runners this browser can't open, or null when unreadable.
  unenrolled: () => Promise<Unenrolled[] | null>
  connect: (grant: Granted) => void
  /// Set Up: open that runner's own screen.
  setUp: (runner: Unenrolled) => void
  /// The lead can't be connected to, by its word: say so on the screen.
  leadDown?: (word: string) => void
  now: () => number
}

/// What a check that ended with `word` says about the runner, or null for one
/// that says nothing about it: this browser's sign-in, its place on the
/// account, or the relay.
export function answerOf(word: string | null): Answer {
  switch (word) {
    case null:
    // The relay only counts tries at a runner that is connected to it, and a
    // runner that has no room said so itself.
    case 'busy':
    // Past these, the runner's own SSH server was reached.
    case 'host_key_changed':
    case 'host_key_unknown':
    case 'key_rejected':
    case 'passkey_declined':
    case 'passkey_late':
    case 'runner_too_old':
    case 'no_sshd':
      return 'yes'
    case 'runner_offline':
    case 'no_answer':
      return 'no'
    case 'not_enrolled':
      return 'unlisted'
    default:
      return 'unchecked'
  }
}

export class RunnerChoice {
  /// Which showing is current: a check that ends after it draws nothing.
  private turn = 0

  constructor(private readonly $: Find) {}

  close(): void {
    this.turn++
    this.$('runner-choice').hidden = true
  }

  /// Which of `runners` a link means, when they share the name it gives: each
  /// with the computer it is on, which is what tells them apart.
  ask(runners: readonly NamedRunner[], pick: (runner: NamedRunner) => void): void {
    this.turn++
    const { $ } = this
    $('runner-choice-title').textContent = say({ say: 'runners_title' })
    $('runner-choice-list').replaceChildren(...runners.map(runner => {
      const item = document.createElement('li')
      const name = document.createElement('strong')
      name.textContent = runner.name ?? runner.label
      const host = document.createElement('span')
      // Two on one computer still differ by install.
      const twin = runners.some(r => r !== runner && r.host === runner.host)
      host.textContent = [runner.host, !runner.host || twin ? runner.installId : null].filter(Boolean).join(' · ')
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = say({ say: 'open_runner' })
      button.setAttribute('aria-label', say({ say: 'open_runner_at', name: name.textContent, at: host.textContent }))
      button.onclick = () => pick(runner)
      item.append(name, host, button)
      return item
    }))
    $('runner-choice-others').hidden = true
    $('runner-choice').hidden = false
  }

  open(deps: ChoiceDeps): void {
    const turn = ++this.turn
    const { $ } = this
    const current = () => turn === this.turn
    const states = new Map<string, HTMLElement>()
    const draw = (id: string, answer: Answer) => {
      const state = states.get(id)
      if (!state) return
      state.textContent = say({ say: 'runner_answers', answer })
      state.dataset.answer = answer
    }

    $('runner-choice-title').textContent = say({ say: 'runners_title' })
    $('runner-choice-list').replaceChildren(...deps.runners.map(grant => {
      const item = document.createElement('li')
      const name = document.createElement('strong')
      name.textContent = grant.label
      const state = document.createElement('span')
      item.append(name, state)
      if (grant.why) {
        state.textContent = unreachable(grant.why, grant.label, grant.cause)
        return item
      }
      states.set(grant.id, state)
      if (grant.id === deps.lead?.id) return item
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'prominent'
      button.textContent = say({ say: 'connect_to' })
      button.setAttribute('aria-label', say({ say: 'connect_to_runner', name: grant.label }))
      button.onclick = () => deps.connect(grant)
      item.append(button)
      return item
    }))
    $('runner-choice-others').hidden = true
    $('runner-choice').hidden = false

    for (const grant of deps.runners) {
      if (!states.has(grant.id)) continue
      const lead = grant.id === deps.lead?.id
      const known = lead && deps.failed !== undefined ? answerOf(deps.failed) : 'unchecked'
      if (known !== 'unchecked') {
        draw(grant.id, known)
        continue
      }
      draw(grant.id, 'checking')
      void deps.look(grant).then(() => null, e => (e as Error).message).then(word => {
        if (!current()) return
        const answer = answerOf(word)
        draw(grant.id, answer)
        if (!lead || !word || !deps.leadDown || (answer !== 'no' && answer !== 'unlisted')) return
        // The screen says it anew, which closes this list: the same list, with
        // the other checks still running, goes on under the new words.
        deps.leadDown(word)
        this.turn = turn
        $('runner-choice').hidden = false
      })
    }

    void deps.unenrolled().catch(() => null).then(listed => {
      if (!current() || !listed?.length) return
      $('runner-choice-others-title').textContent = say({ say: 'not_here_title' })
      drawUnenrolled($('runner-choice-others-list'), listed, deps.setUp, deps.now())
      $('runner-choice-others').hidden = false
    })
  }
}
