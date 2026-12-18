/// Links a person can read (ov-1885, reports/ov-1874.md): `?runner=carson&
/// workspace=ov&ticket=ov-1885` for `?runner=<uuid>&workspace=<uuid>&ticket=<uuid>`.
///
/// Only the address is translated, here. Everything inside the page holds
/// UUIDs: each history entry keeps its UUID address beside its state
/// (`exact`), and where the page is gets read from that, so Back after a
/// reload, or after a name has changed, lands where it did.
///
/// - **A UUID is tried first**, so no name can take over an old link.
/// - **Case is ignored.**
/// - **A word that names nothing is left as it is**, for the page to say so.
///   Nothing falls back to another runner or workspace.
/// - **A name is written only if it leads back** to the thing it was written
///   for; otherwise the UUID is.

import type { Win } from './glacier/app'

/// A runner this browser was added to, with what the account calls it now.
export interface NamedRunner {
  id: string
  /// The name this browser saved when it was added.
  label: string
  /// Its name on the Account page, once read.
  name?: string | null
  host?: string | null
  installId?: string | null
}

interface Space { id: string; prefix?: string; former?: string[] }
interface Tree { id: string; name?: string; workspace?: string | null }
interface Pane { id: string }
export interface Places { workspaces?: Space[]; worktrees?: Tree[]; terminals?: Pane[] }

/// What opening a link asks of the runner.
export interface LinkRunner {
  ticketByKey(key: string): Promise<string>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const isUuid = (word: string): boolean => UUID.test(word)
const same = (a: string | null | undefined, b: string): boolean => !!a && a.toLowerCase() === b.toLowerCase()

/// A name as it reads in an address: lowercase, with everything but letters,
/// digits, `-` and `_` a dash. Empty when no letter or digit is left.
export function slug(name: string): string {
  const word = name.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
  return /[a-z0-9]/.test(word) ? word : ''
}

/// The end of a UUID the CLI prints and takes; null for an id that isn't one.
const shortId = (id: string): string | null => (isUuid(id) ? id.slice(-8).toLowerCase() : null)

/// A runner's names in an address, the plainest first.
function runnerWords(runner: NamedRunner): string[] {
  const { name, installId } = runner
  if (!name) return []
  const word = slug(name)
  if (!installId) return word ? [word] : []
  return word ? [word, `${word}-${installId.toLowerCase()}`] : [installId.toLowerCase()]
}

/// The runners `word` names: one, none, or several with the same name, which
/// only a person can choose between. A current name beats an older saved one.
export function findRunners<T extends NamedRunner>(runners: readonly T[], word: string): T[] {
  const byId = runners.find(r => same(r.id, word))
  if (byId) return [byId]
  const asked = word.toLowerCase()
  const current = runners.filter(r => runnerWords(r).includes(asked))
  return current.length ? current : runners.filter(r => slug(r.label) === asked)
}

export function findSpace(spaces: readonly Space[], word: string): Space | undefined {
  return spaces.find(s => same(s.id, word))
    ?? spaces.find(s => same(s.prefix, word))
    ?? spaces.find(s => s.former?.some(old => same(old, word)))
}

/// The one of `items` whose short ID `word` is.
function byShortId<T extends { id: string }>(items: readonly T[], word: string): T | undefined {
  const found = items.filter(item => same(shortId(item.id), word))
  return found.length === 1 ? found[0] : undefined
}

export function findWorktree(trees: readonly Tree[], word: string, workspace: string | null): Tree | undefined {
  const byId = trees.find(t => same(t.id, word))
  if (byId) return byId
  const near = workspace ? trees.filter(t => t.workspace === workspace) : trees
  const exact = near.filter(t => t.name === word)
  const named = exact.length ? exact : near.filter(t => same(t.name, word))
  return named.length ? (named.length === 1 ? named[0] : undefined) : byShortId(trees, word)
}

export function findTerminal(panes: readonly Pane[], word: string): Pane | undefined {
  return panes.find(p => same(p.id, word)) ?? byShortId(panes, word)
}

/// A key with a prefix. A very old board's bare `-3` is on every such board,
/// so a link to one keeps the UUID.
const KEY = /^[a-z0-9]+-[0-9]+$/i

type Params = 'runner' | 'workspace' | 'worktree' | 'terminal' | 'agent' | 'ticket'

/// The parts of a window this uses, so a test can hand in a fake.
export type LinkWindow = Win

export class ReadableLinks {
  private runners: readonly NamedRunner[] = []
  /// The runner in front, which every place and key below is on.
  private front: string | null = null
  private places: Required<Places> = { workspaces: [], worktrees: [], terminals: [] }
  /// Ticket keys by UUID, on any runner, and UUIDs by key on the one in front.
  private keys = new Map<string, string>()
  private tickets = new Map<string, string>()
  private keyOf: (ticket: string) => string | undefined = () => undefined
  private rewritten: () => void = () => {}

  constructor(private readonly win: () => LinkWindow) {}

  // ---- what the page has learned ----

  /// This browser's runners, by the names the account has for them now.
  named(runners: readonly NamedRunner[]): void {
    this.runners = runners
    this.refresh()
  }

  known(): readonly NamedRunner[] {
    return this.runners
  }

  /// The page is on `runner`: what was known of another's places goes.
  connected(runner: string): void {
    if (this.front === runner) return
    this.front = runner
    this.places = { workspaces: [], worktrees: [], terminals: [] }
    this.tickets.clear()
  }

  /// A `work_inventory` answer, from the runner in front.
  inventory(raw: string): void {
    const { workspaces = [], worktrees = [], terminals = [] } = JSON.parse(raw) as Places
    this.places = { workspaces, worktrees, terminals }
    this.refresh()
  }

  ticket(id: string, key: string | null | undefined, front = true): void {
    if (!key) return
    this.keys.set(id, key)
    if (front) this.tickets.set(key.toLowerCase(), id)
  }

  /// The frame: its rows know their tickets' keys, and it draws its own links
  /// again (`rewritten`) when the address is said another way.
  drawnBy(keyOf: (ticket: string) => string | undefined, rewritten: () => void): void {
    this.keyOf = keyOf
    this.rewritten = rewritten
  }

  // ---- from names to UUIDs ----

  exact(address: URL): URL {
    const url = new URL(address.href)
    const turn = (name: Params, find: (word: string) => string | undefined): void => {
      const word = url.searchParams.get(name)
      const id = word ? find(word) : undefined
      if (id && id !== word) url.searchParams.set(name, id)
    }
    turn('runner', word => {
      const found = findRunners(this.runners, word)
      return found.length === 1 ? found[0].id : undefined
    })
    const runner = url.searchParams.get('runner')
    if (runner && runner !== this.front) return url
    turn('workspace', word => findSpace(this.places.workspaces, word)?.id)
    turn('worktree', word => findWorktree(this.places.worktrees, word, url.searchParams.get('workspace'))?.id)
    // A ticket's agent is named by its terminal.
    for (const name of ['terminal', 'agent'] as const) turn(name, word => findTerminal(this.places.terminals, word)?.id)
    turn('ticket', word => (isUuid(word) ? undefined : this.tickets.get(word.toLowerCase())))
    return url
  }

  // ---- and back ----

  readable(address: URL): URL {
    const url = new URL(address.href)
    const { workspaces, worktrees, terminals } = this.places
    const workspace = url.searchParams.get('workspace')
    const turn = (name: Params, words: (id: string) => (string | null | undefined)[], find: (word: string) => string | undefined): void => {
      const id = url.searchParams.get(name)
      const word = id ? words(id).find(word => word && find(word) === id) : undefined
      if (word) url.searchParams.set(name, word)
    }
    turn('runner', id => runnerWords(this.runners.find(r => r.id === id) ?? { id, label: '' }), word => {
      const found = findRunners(this.runners, word)
      return found.length === 1 ? found[0].id : undefined
    })
    turn('workspace', id => [workspaces.find(s => s.id === id)?.prefix], word => findSpace(workspaces, word)?.id)
    turn('worktree', id => {
      const tree = worktrees.find(t => t.id === id)
      return tree ? [tree.name, shortId(id)] : []
    }, word => findWorktree(worktrees, word, workspace)?.id)
    for (const name of ['terminal', 'agent'] as const) turn(name, id => (terminals.some(t => t.id === id) ? [shortId(id)] : []), word => findTerminal(terminals, word)?.id)
    const ticket = url.searchParams.get('ticket')
    const key = ticket ? this.keyFor(ticket) : undefined
    if (key) url.searchParams.set('ticket', key)
    // A card's page names its ticket after the `#`.
    const hash = new URLSearchParams(url.hash.slice(1))
    const card = hash.get('ticket')
    const cardKey = card ? this.keyFor(card) : undefined
    if (cardKey) {
      hash.set('ticket', cardKey)
      url.hash = hash.toString()
    }
    return url
  }

  private keyFor(ticket: string): string | undefined {
    const key = this.keys.get(ticket) ?? this.keyOf(ticket)
    return key && KEY.test(key) ? key : undefined
  }

  // ---- the page's own address ----

  /// Where the page is, in UUIDs.
  here(): URL {
    const { location, history } = this.win()
    const kept = (history.state as { exact?: unknown } | null)?.exact
    return typeof kept === 'string' ? new URL(kept) : this.exact(new URL(location.href))
  }

  /// Move the page to `url`, written in UUIDs: a new history entry, or this
  /// one's when `push` is false.
  move(state: unknown, url: URL | string, push: boolean): void {
    const exact = new URL(url, this.win().location.href)
    const kept = { ...(state as object | null), exact: exact.href }
    const { history } = this.win()
    if (push) history.pushState(kept, '', this.readable(exact).href)
    else history.replaceState(kept, '', this.readable(exact).href)
    for (const told of this.watchers) told()
  }

  private readonly watchers = new Set<() => void>()

  /// Told after every write of the address, whoever made it (the frame's navigator
  /// writes here too, without `URL_MOVED`). Sends no event, so nothing loops.
  watch(told: () => void): void {
    this.watchers.add(told)
  }

  /// Something was learned: say the same address the readable way, in place.
  refresh(): void {
    const { location, history } = this.win()
    const here = this.here()
    if (this.readable(here).href === location.href) return
    this.move(history.state, here, false)
    this.rewritten()
  }

  /// The address was opened from a link: turn what it names into UUIDs, with
  /// `inventory` just read and its ticket asked for by key. A key the runner
  /// has no ticket for stays, and the Board says so.
  async open(runnerId: string, inventory: string, runner: LinkRunner): Promise<URLSearchParams> {
    this.connected(runnerId)
    this.inventory(inventory)
    let url = this.here()
    const word = url.searchParams.get('ticket')
    if (word && !isUuid(word)) {
      const found = JSON.parse(await runner.ticketByKey(word).catch(() => 'null')) as { id: string; key: string; workspace: string | null } | null
      if (found) {
        this.ticket(found.id, found.key)
        // The word may be a key it used to have.
        this.tickets.set(word.toLowerCase(), found.id)
        url.searchParams.set('ticket', found.id)
        if (!url.searchParams.has('workspace') && found.workspace) url.searchParams.set('workspace', found.workspace)
      }
    }
    url = this.exact(url)
    this.move(this.win().history.state, url, false)
    return url.searchParams
  }

  /// The window the frame's navigator moves: it reads and writes UUIDs.
  readonly frame: Win = {
    location: ((links: ReadableLinks) => ({ get href() { return links.here().href } }))(this),
    history: ((links: ReadableLinks) => ({
      get state() { return links.win().history.state },
      pushState: (state: unknown, _title: string, url: string) => links.move(state, url, true),
      replaceState: (state: unknown, _title: string, url: string) => links.move(state, url, false),
      back: () => links.win().history.back(),
    }))(this),
    addEventListener: (type, listener) => this.win().addEventListener(type, listener),
    removeEventListener: (type, listener) => this.win().removeEventListener(type, listener),
    written: url => this.readable(new URL(url)).href,
  }
}

/// The page's own, told of each runner and place as the page learns it.
const pageLinks = (): ReadableLinks => new ReadableLinks(() => window)
export const links = pageLinks()
