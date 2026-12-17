/// Many panes on one SSH connection (ov-774, plan-763 slice 11).
///
/// A pane's bytes ride an SSH channel of their own, and the runner's sshd
/// allows `MaxSessions` (10) channels on a connection, one of which is the
/// control channel every call and keystroke uses. So at most
/// `MAX_LIVE_PANES` panes are attached at once. Nine would fill the
/// connection. sshd frees a closed channel only when the runner's side has
/// closed too, so for a moment a pane that was let go and the one replacing it
/// both count: with eight panes, twelve opened in a row reached ten of ten
/// (ov-774's check). Seven leaves two channels of room for that.
///
/// - **A pane stays attached when it is hidden**, so a build running in one
///   keeps scrolling there while another is in front.
/// - **Hidden panes are detached first, least recently shown first**, to make
///   room for the one being opened. A detached pane keeps its screen; going
///   back to it attaches it again, the runner's replay replaces what it
///   showed (`PaneView.resume`), and it is never blank in between.
/// - **A reconnect puts every attached pane back**, the one in front first.
///
/// What a pane is lives behind `Pane`, so a test plays the terminals and
/// counts the channels with no browser.

/// The most panes attached at once on one connection.
export const MAX_LIVE_PANES = 7

/// How many times a refused attach is tried again, and how long to wait
/// between tries, for the runner to free the channel just given back.
const RETRIES = 5
const RETRY_MS = 200

/// How many panes one runner's sshd has shown it will hold. The page keeps one
/// per runner for the session, so a reload of the terminal list, or a new
/// connection, doesn't forget what a refusal taught.
export interface Budget {
  max: number
  /// The panes this tab may attach now that others share its login (ov-1898),
  /// or `MAX_LIVE_PANES` with none.
  share?: number
  /// Terminals attached outside the set, each on a channel of its own: a
  /// ticket's Terminal tab (ov-1757). Each takes a hidden pane's place.
  beside?: number
}

/// The part of a pane view the set drives.
export interface Pane<R> {
  /// Attached, or attaching: it holds a channel, or is about to.
  readonly active: boolean
  readonly usesChannel?: boolean
  /// It has shown a terminal before, so its screen is worth keeping.
  readonly used: boolean
  /// Put it in front (true) or out of sight (false).
  show(on: boolean): void
  /// Attach `terminal` from `runner`. `resuming` keeps what the screen shows
  /// until the runner's replay arrives.
  attach(runner: R, terminal: string, ended: () => void, resuming: boolean): Promise<void>
  /// Let the channel go. The screen stays.
  detach(): void
  dispose(): void
}

export class PaneSet<R> {
  private readonly panes = new Map<string, Pane<R>>()
  /// Terminal ids, least recently put in front first.
  private recent: string[] = []
  private visible: string[] = []
  /// Panes this set detached to make room: not put back by a reconnect.
  private readonly letGo = new Set<string>()

  constructor(
    private readonly make: (terminal: string) => Pane<R>,
    private readonly budget: Budget = { max: MAX_LIVE_PANES },
    private readonly wait: () => Promise<void> = () => new Promise(done => setTimeout(done, RETRY_MS)),
  ) {}

  /// The terminal in front.
  get shown(): string | null {
    return this.visible[0] ?? null
  }

  /// The terminals holding a channel, or about to.
  get live(): string[] {
    return [...this.panes].filter(([, pane]) => pane.active).map(([id]) => id)
  }

  /// Put `terminal` in front, attached. `ended` is told when its stream stops
  /// while it is in front.
  async open(terminal: string, runner: R, ended: (id: string) => void): Promise<void> {
    this.display([terminal])
    await this.openVisible(terminal, runner, ended)
  }

  /// IDs arrive in focus order from the layout. Keep both leaves visible and
  /// keep the hidden screens available for a later visit.
  display(ids: string[]): void {
    for (const id of this.visible) if (!ids.includes(id)) this.panes.get(id)?.show(false)
    for (const id of ids) {
      let pane = this.panes.get(id)
      if (!pane) {
        pane = this.make(id)
        this.panes.set(id, pane)
      }
      if (!this.visible.includes(id)) pane.show(true)
    }
    this.visible = ids
    this.recent = [...this.recent.filter(id => !ids.includes(id)), ...ids.slice().reverse()]
  }

  async openVisible(terminal: string, runner: R, ended: (id: string) => void): Promise<void> {
    const pane = this.panes.get(terminal)
    if (!pane || !this.visible.includes(terminal) || pane.active) return
    await this.attach(terminal, pane, runner, ended)
  }

  forget(id: string): void {
    this.panes.get(id)?.dispose()
    this.panes.delete(id)
    this.visible = this.visible.filter(visible => visible !== id)
    this.recent = this.recent.filter(recent => recent !== id)
    this.letGo.delete(id)
  }

  clear(): void {
    this.display([])
  }

  /// Give channels back down to the budget, which another tab on this
  /// connection or a ticket's terminal just took some of (ov-1898). What is
  /// on screen stays.
  fit(): void {
    this.makeRoom('', 1)
  }

  private get max(): number {
    return Math.min(this.budget.max, this.budget.share ?? MAX_LIVE_PANES)
  }

  disconnect(): void {
    for (const pane of this.panes.values()) pane.detach()
  }

  /// A new connection: attach again every pane that was attached, the one in
  /// front first. A pane that can't be (its terminal ended) is left as it is;
  /// the one in front reports why.
  async resume(runner: R, ended: (id: string) => void, onFailure?: (id: string, error: unknown) => void): Promise<void> {
    const ids = [...this.visible, ...[...this.panes.keys()].filter(id =>
      !this.visible.includes(id) && !this.letGo.has(id) && this.panes.get(id)?.used)]
    this.disconnect()
    let failure: unknown
    for (const id of ids) {
      const pane = this.panes.get(id)
      if (!pane) continue
      try {
        await this.attach(id, pane, runner, ended)
      } catch (e) {
        if (!this.visible.includes(id)) continue
        if (onFailure) onFailure(id, e)
        else failure ??= e
      }
    }
    if (failure) throw failure
  }

  dispose(): void {
    for (const pane of this.panes.values()) pane.dispose()
    this.panes.clear()
    this.recent = []
    this.letGo.clear()
    this.visible = []
  }

  private async attach(id: string, pane: Pane<R>, runner: R, ended: (id: string) => void): Promise<void> {
    this.letGo.delete(id)
    const told = () => {
      if (this.visible.includes(id)) ended(id)
    }
    if (pane.usesChannel === false) {
      await pane.attach(runner, id, told, pane.used)
      return
    }
    // Where the runner has shown a lower limit, a channel just given back
    // still counts against it: wait for it to be freed rather than be refused
    // again.
    if (this.makeRoom(id) && this.max < MAX_LIVE_PANES) await this.wait()
    if (this.live.filter(other => other !== id).length >= this.max) {
      throw new Error('exec_failed')
    }
    try {
      await pane.attach(runner, id, told, pane.used)
    } catch (e) {
      // A channel the runner refused: its sshd allows fewer than the budget
      // assumes. The panes holding a channel now are the number that worked;
      // one fewer leaves room for a channel still closing. Keep that as the
      // budget and give back down to it.
      const worked = this.live.filter(other => other !== id).length
      if ((e as Error).message !== 'exec_failed' || worked === 0) throw e
      const learned = Math.max(1, Math.min(this.max, worked - 1))
      // Other tabs' channels counted too, so it holds only while they do.
      if ((this.budget.share ?? MAX_LIVE_PANES) < MAX_LIVE_PANES) this.budget.share = learned
      else this.budget.max = learned
      this.makeRoom(id)
      if (this.live.filter(other => other !== id).length >= worked && !this.releaseOne(id)) throw e
      // The runner frees a channel only once its side has closed too, so the
      // one just given back may still count: wait a moment and try again.
      for (let tries = 1; ; tries++) {
        await this.wait()
        try {
          await pane.attach(runner, id, told, pane.used)
          return
        } catch (again) {
          if ((again as Error).message !== 'exec_failed' || tries >= RETRIES) throw again
        }
      }
    }
  }

  /// Detach hidden panes, least recently shown first, until `id` fits. True if
  /// any was detached.
  private makeRoom(id: string, over = 0): boolean {
    let released = false
    while (this.live.filter(other => other !== id).length + (this.budget.beside ?? 0) >= this.max + over) {
      if (!this.releaseOne(id)) break
      released = true
    }
    return released
  }

  private releaseOne(keep: string): boolean {
    const victim = this.recent.find(id => id !== keep && !this.visible.includes(id) && this.panes.get(id)?.active)
    if (!victim) return false
    this.panes.get(victim)?.detach()
    this.letGo.add(victim)
    return true
  }
}
