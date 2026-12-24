/// What the page says about its link to the runner in front: which way it
/// goes, why it was opened, and the notice above the terminal when it is not
/// up. Moved out of app.ts (ov-1623) to keep that file within its budget.

import { runnerHealth, type WebRunner } from 'fc-web'

import { connectFailure, connectSteps, type Fix } from './copy'
import { withPasskeyDetail } from './passkey-errors'
import { cameBack, firstOpening, type LinkView, type Opening, type Reconnector } from './reconnect'
import { shell } from './shell/store'
import type { Path, RunnerConn } from './tunnel'

/// What the notice needs from the page around it.
export interface FrontPage {
  /// Whether the work screen is already up.
  screenUp(): boolean
  /// Bring the work screen forward.
  showWork(): void
  /// The notice's Reconnect.
  reconnect(): void
}

export class FrontLink {
  /// The runner in front's id, or empty before there is one.
  runner = ''
  /// Which way the front runner's connection goes, once it has said.
  path: Path | null = null
  /// Whether this page has opened its first link to the runner in front.
  private openedOne = false
  /// How the page was loaded, once its first link has asked.
  private loaded: Opening | null = null

  constructor(private readonly page: FrontPage) {}

  /// Why the page is opening a link to the runner in front (ov-1623): the
  /// first says how the page was loaded, any later one is a Connect.
  opening(): Opening {
    if (this.openedOne) return 'connect'
    this.openedOne = true
    const entry = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined
    return (this.loaded = firstOpening(entry?.type))
  }

  /// Whether the page came back to the runner of `scope` (reconnect.ts
  /// `cameBack`): the others then wait for Connect, and ask for no touch.
  cameBack(scope: string): boolean {
    return cameBack(history.state?.workspaceScope, scope, this.loaded)
  }

  /// The shared core's words for the connection (`workday::health`).
  private health(view: LinkView, label: string): { state: string; title: string | null; detail: string | null; action: string | null } {
    return JSON.parse(runnerHealth(label, JSON.stringify(view.kind === 'up' ? { ...view, path: this.path } : view)))
  }

  /// Ask the front connection which way it goes, and say so on the runner
  /// line. Asked again with each refresh: ICE can move a relayed connection to
  /// a direct path.
  async showPath(rec: Reconnector<WebRunner, RunnerConn>, label: string): Promise<void> {
    const conn = rec.connection
    const path = (await conn?.path()) ?? null
    if (!path || path === this.path || rec.connection !== conn || !rec.up) return
    this.path = path
    shell.set({ runner: { ...shell.read().runner, health: this.health({ kind: 'up' }, label).state } })
  }

  /// What the page says about the connection: nothing while it is up, a small
  /// spinner while it comes back by itself, and a toast with Reconnect only once
  /// a click is wanted (ov-1909). True then.
  /// `steps` gives a can't-connect step's button: a failure no try can mend
  /// offers its fix beside Reconnect (ov-1719).
  show(view: LinkView, label: string, steps?: (fix: Fix) => { label: string; run: () => void }): boolean {
    // The first connection is still listing terminals; the screen is not up yet.
    if (view.kind !== 'up' || this.page.screenUp()) this.page.showWork()
    // A new connection says its own path once it is asked.
    if (view.kind !== 'up') this.path = null
    const health = this.health(view, label)
    const action = health.action
    const asks = !!action
    shell.set({
      runner: { ...shell.read().runner, health: health.state, ...(view.kind !== 'up' ? { runtime: '' } : {}) },
      // The core's words for it, said by the spinner.
      linking: asks ? '' : (health.title ?? ''),
      linkLost: asks,
    })
    if (!action) {
      shell.notices.clear('link')
      return false
    }
    const fix = 'word' in view && steps ? connectSteps(view.word)[0] : 'retry'
    // A failed connect carries its failure word; the copy for it is still this
    // page's own (copy.ts), as it was in app.ts before the move.
    // A passkey the browser refused has what the browser said after it: this
    // toast has no Details (ov-1903). The try the page made by itself carries
    // no word, only that the passkey stopped it.
    const detail = 'word' in view
      ? withPasskeyDetail(view.word, connectFailure(view.word, label))
      : view.kind === 'reconnecting' && view.stuck?.why === 'passkey'
        ? withPasskeyDetail('passkey_declined', health.detail ?? '')
        : health.detail
    shell.notices.say('link', {
      stays: true,
      title: detail ? `${health.title}. ${detail}` : (health.title ?? ''),
      kind: 'error',
      action: { label: action, run: () => this.page.reconnect() },
      second: fix !== 'retry' && steps ? steps(fix) : undefined,
    })
    return true
  }
}
