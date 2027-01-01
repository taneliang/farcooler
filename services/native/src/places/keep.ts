/// Where the person left each workspace, kept past the app's end (ov-2246): its list, what is open in it, how far each is
/// scrolled, the Board's tab and what is searched there; which workspaces are pinned; and whether the chat has the whole
/// display. By runner, and the account's, as its unfinished messages are (drafts/keep.ts), which hold the words themselves.
///
/// Ids and places only: nothing that anyone said is here. What waited isn't either, as it is read again.
///
/// Only type imports: the Node tests load this file as it is.

import type { Nav, Space } from '@farcooler/glacier-core/select/navigation'

/// Where it is kept. Either call may throw while the phone is locked.
export interface Kept { get(): string | null; set(value: string): void }

export interface Places {
  readonly full: boolean
  readonly spaces: Nav['spaces']
  /// The pinned workspaces, the last pinned last.
  readonly pins: readonly string[]
  /// The Board's tab in each workspace, where it isn't its first.
  readonly tabs: Readonly<Record<string, string | null>>
}
export const NO_PLACES: Places = Object.freeze({ full: false, spaces: {}, pins: [], tabs: {} })

interface All { v: 1; account: string | null; runners: Record<string, Places> }

/// As it is written down: no question that waits, and of what is typed the Board's search alone.
const still = ({ waiting: _, typed, ...space }: Space): Space =>
  ({ ...space, waiting: null, typed: typed.search ? { search: typed.search } : {} })

const isSpace = (space: unknown): space is Space => {
  const { place, lists, typed } = (space ?? {}) as Partial<Space>
  return typeof place === 'string' && typeof typed === 'object' && typed !== null && !!lists && !!lists[place] && ['needs', 'board', 'landings', 'home'].every(each => typeof lists[each as keyof typeof lists] === 'object')
}

export class PlacesKeeper {
  /// Sign Out moves this on, and a write from before it is dropped.
  private generation = 0
  constructor(private readonly kept: Kept) {}

  private read(): All {
    try {
      const all = JSON.parse(this.kept.get() || 'null') as All | null
      if (all?.v === 1 && typeof all.runners === 'object') return all
    } catch {
      // Locked, or not ours: nothing was kept.
    }
    return { v: 1, account: null, runners: {} }
  }

  /// `account` is signed in: what another left goes.
  claim(account: string): void {
    try {
      const all = this.read()
      if (all.account === account) return
      if (all.account !== null) this.generation++
      this.kept.set(JSON.stringify({ v: 1, account, runners: all.account === null ? all.runners : {} } satisfies All))
    } catch {
      // Locked: the next launch claims.
    }
  }

  /// Signing out.
  forget(): void {
    this.generation++
    this.kept.set('')
  }

  of(runner: string): Places {
    const was = this.read().runners[runner]
    if (!was || typeof was.spaces !== 'object' || !Array.isArray(was.pins)) return NO_PLACES
    return { full: !!was.full, pins: was.pins, tabs: was.tabs ?? {}, spaces: Object.fromEntries(Object.entries(was.spaces).filter(([, space]) => isSpace(space))) }
  }

  /// Writes `runner`'s places down, until the app starts over for another. `all` is whether `now` has every workspace there
  /// is. Until the runner has named them it may have one alone, or only a stand-in for it (`nameless`), and the rest stay
  /// as they were kept: an app opened and closed with no runner to hear loses none of them.
  keeps(runner: string, nameless: string): (now: Places, all: boolean) => void {
    const born = this.generation
    let written = ''
    return (now, whole) => {
      if (born !== this.generation) return
      const spaces = Object.fromEntries(Object.entries(now.spaces).flatMap(([id, space]) => whole || id !== nameless ? [[id, still(space)]] : []))
      const places: Places = { ...now, spaces: whole ? spaces : { ...this.of(runner).spaces, ...spaces } }
      const says = JSON.stringify(places)
      if (says === written) return
      try {
        const all = this.read()
        this.kept.set(JSON.stringify({ ...all, runners: { ...all.runners, [runner]: places } } satisfies All))
        written = says
      } catch {
        // Locked: the next change is written with this one.
      }
    }
  }
}
