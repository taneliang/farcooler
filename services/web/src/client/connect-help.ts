/// What the connect screen offers when its runner can't be reached: the step
/// that fixes it (ov-1719), and the account's other runners (ov-1873). Kept
/// beside app.ts so that file stays inside the line budget.

import type { Unenrolled } from './add-runner'
import type { Target } from './doors'
import { connectFailure, connectSteps, type Fix, fixLabel } from './copy'
import type { Granted } from './device'
import type { RunnerChoice } from './runner-choice'
import { say } from './say'
import type { Session } from './session'
import { findRunners, links } from './readable-links'
import { moveUrl } from './url-moves'
import { destination, linkedRunner } from './work-screen'

/// What these screens need of the page around them.
export interface ConnectHelpPage<S extends Session> {
  status: (title: string, detail: string, action?: { label: string; run: () => void }, cancel?: () => void, cancelLabel?: string) => void
  choice: RunnerChoice
  listUnenrolled: (session: S) => Promise<Unenrolled[] | null>
  connectTo: (session: S, target: Granted) => Promise<void>
  letIn: (session: S, target: Target) => Promise<void>
  addAgain: (session: S) => Promise<void>
  signOut: () => void
  /// Start again with the address as it is now.
  work: (session: S) => Promise<void>
}

export function connectHelp<S extends Session>(page: ConnectHelpPage<S>) {
  /// Every runner of the account under the screen that is up, so one that
  /// doesn't answer is never the only way in. `lead` is the one the screen is
  /// about; `failed` is why connecting to it just didn't work; `down` hears
  /// that it can't be connected to.
  function offerRunners(session: S, lead: Granted | null, { down, failed }: { down?: (word: string) => void; failed?: string } = {}): void {
    // `farcooler web` serves one runner: the computer it runs on.
    if (session.local) return
    page.choice.open({
      runners: session.device.runners ?? [],
      lead,
      failed,
      look: session.dialer.look(),
      unenrolled: () => page.listUnenrolled(session),
      connect: grant => {
        // The address may name the other runner, and a workspace and terminal
        // only it has. A reload then comes back to the one picked.
        moveUrl(null, destination(grant.id, null), false)
        void page.connectTo(session, grant)
      },
      setUp: runner => void page.letIn(session, { name: runner.name, grantKey: runner.grantKey, grantId: runner.grantId }),
      leadDown: down,
      now: () => Date.now(),
    })
  }

  /// A can't-connect step's button (copy.ts `connectSteps`). `leave` lets go
  /// of the connection first, where there may be one.
  function connectFix(session: S, target: Granted, fix: Fix, leave = () => {}) {
    const run = {
      add_again: () => void page.addAgain(session),
      let_in: () => { leave(); void page.letIn(session, { name: target.label, grantId: target.id }) },
      sign_out: page.signOut,
      reload: () => location.reload(),
      retry: () => void page.connectTo(session, target),
    }[fix]
    return { label: fixLabel(fix), run }
  }

  /// `target` can't be connected to: why, the step that fixes it, and Let
  /// This Browser In or Try Again beside it.
  function cantConnect(session: S, target: Granted, word: string, leave?: () => void): void {
    const [fix, other] = connectSteps(word).map(step => connectFix(session, target, step, leave))
    const others = !session.local && session.device.runners?.some(r => r.id !== target.id && r.why === '')
    const why = connectFailure(word, target.label)
    page.status(say({ say: 'cant_connect', name: target.label }), others ? `${why} ${say({ say: 'or_another_runner' })}` : why, fix, other.run, other.label)
  }

  /// The names the account has for this browser's runners now, so the address
  /// can say them (ov-1885). Read once for the runners it holds, and never in
  /// the way of connecting.
  let named: { of: string; read: Promise<void> } | null = null
  function nameRunners(session: S): Promise<void> {
    if (session.local) return Promise.resolve()
    const held = session.device.runners ?? []
    const of = held.map(r => r.id).join()
    if (named?.of === of) return named.read
    const read = session.dialer.names(held).then(runners => {
      links.named(runners)
      // Nothing was read: ask again next time.
      if (!runners.some(r => r.name)) named = null
    })
    named = { of, read }
    return read
  }

  /// Which runner the address names, when it names one by name: the address
  /// then holds its ID, and this is true. False when two have the name and the
  /// page is asking which. One that names none is left for the page to say so.
  async function linkNames(session: S): Promise<boolean> {
    const runners = session.device.runners ?? []
    const word = linkedRunner()
    if (!word || session.local || runners.some(r => r.id === word)) return true
    page.status(say({ say: 'finding_runner' }), '')
    await nameRunners(session)
    const found = findRunners(links.known(), word)
    if (found.length > 1) {
      page.status(say({ say: 'which_runner' }), say({ say: 'which_runner_detail', count: found.length, name: word }))
      page.choice.ask(found, grant => {
        // Only the runner: the workspace and ticket are what the link is for.
        const url = links.here()
        url.searchParams.set('runner', grant.id)
        moveUrl(history.state, url, false)
        void page.work(session)
      })
      return false
    }
    if (found.length) moveUrl(history.state, links.here(), false)
    return true
  }

  return { offerRunners, connectFix, cantConnect, linkNames, nameRunners }
}
