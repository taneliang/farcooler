/// Navigation without a reload (ov-1751 §4, the Electron window): the route
/// is the URL (route/route.ts), and moving is `history.pushState` followed by
/// a notification, so no click, key or palette command ever loads a page.
/// One instance per window, made by the app layer and given to the shell;
/// the shell reads it with `useSyncExternalStore`.
///
/// Each push records how deep the stack is in `history.state`, so ⌘[ knows
/// whether going back stays inside the app: it does `history.back()` when it
/// does, and otherwise (a link opened straight onto a ticket) replaces the
/// URL with the screen the ticket was on.

import { routeUrl, type Route, type Screen } from '../route/route'

/// The parts of a window the navigator uses, so a test can hand in a fake.
export interface Win {
  location: { href: string }
  history: {
    state: unknown
    pushState(state: unknown, title: string, url: string): void
    replaceState(state: unknown, title: string, url: string): void
    back(): void
  }
  addEventListener(type: 'popstate', listener: () => void): void
  removeEventListener(type: 'popstate', listener: () => void): void
  /// How the address bar says `url`, when that isn't how the app does.
  written?(url: string): string
}

export class Navigator {
  private readonly listeners = new Set<() => void>()
  private readonly onPop = (): void => this.tell()

  constructor(private readonly win: Win) {
    win.addEventListener('popstate', this.onPop)
  }

  /// The current URL, as the string `useSyncExternalStore` compares.
  readonly read = (): string => this.win.location.href

  /// The same as the address bar says it, which can change while `read` doesn't.
  readonly shown = (): string => this.win.written?.(this.read()) ?? this.read()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /// How many pushes of ours are under the current entry.
  get depth(): number {
    const state = this.win.history.state as { depth?: number } | null
    return state && typeof state.depth === 'number' ? state.depth : 0
  }

  /// Show `route`: a new history entry, or the current one when `replace`.
  go(route: Route, replace = false): void {
    const url = routeUrl(new URL(this.win.location.href), route)
    if (url.href === this.win.location.href) return
    if (replace) this.win.history.replaceState({ depth: this.depth }, '', url.href)
    else this.win.history.pushState({ depth: this.depth + 1 }, '', url.href)
    this.tell()
  }

  /// `route` as a link: its address for a new tab, on the runner in front.
  href(route: Route): string {
    const here = new URL(this.win.location.href)
    const runner = here.searchParams.get('runner')
    here.hash = ''
    here.search = runner ? new URLSearchParams({ runner }).toString() : ''
    const url = routeUrl(here, route).href
    return new URL(this.win.written?.(url) ?? url).search
  }

  /// ⌘[. Returns whether it went anywhere.
  back(route: Route): boolean {
    if (this.depth > 0) {
      this.win.history.back()
      return true
    }
    if (route.ticket !== null) {
      this.go({ ...route, ticket: null, tab: null, agent: null }, true)
      return true
    }
    return false
  }

  /// Go to `screen`, dropping the open ticket and the terminal an old page was showing: a tab opens its screen,
  /// not the page it was tapped over (ov-1760).
  screen(route: Route, screen: Screen): void {
    const url = routeUrl(new URL(this.win.location.href), { ...route, screen, ticket: null, tab: null, agent: null })
    url.searchParams.delete('terminal')
    if (url.href === this.win.location.href) return
    this.win.history.pushState({ depth: this.depth + 1 }, '', url.href)
    this.tell()
  }

  /// The URL changed under us (the old pages move it with `replaceState` and
  /// `pushState` of their own): tell the readers to look again.
  sync(): void {
    this.tell()
  }

  dispose(): void {
    this.win.removeEventListener('popstate', this.onPop)
    this.listeners.clear()
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
