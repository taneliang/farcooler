import { links } from './readable-links'
import { moveUrl } from './url-moves'
import { destination, linkedRunner } from './work-screen'
import type { Page, Slot, Tab } from './workspace-layout'

export interface Route {
  space: string | null
  page: Page
  tab: Tab
  terminal?: string
  worktree?: string
  boardTask?: string
  /// The Board's tab, or its open ticket's: the `tab` the frame reads.
  boardTab?: string
  /// The agent its open ticket shows, by its terminal, when one was asked for: the `agent` the frame reads.
  boardAgent?: string
  slot?: Slot
  ticket?: { runner: string; id: string; key: string; title: string; record?: boolean }
}

export function workspaceUrl(runner: string, route: Route): URL {
  const { space, page, terminal, worktree, boardTask, ticket } = route
  const url = destination(runner, space, terminal, worktree)
  if (page === 'board') {
    url.searchParams.set('view', 'board')
    if (boardTask) url.searchParams.set('ticket', boardTask)
    if (route.boardTab) url.searchParams.set('tab', route.boardTab)
    if (boardTask && route.boardAgent) url.searchParams.set('agent', route.boardAgent)
  } else {
    // The frame (glacier/shell) reads where you are from `view`, so Needs You,
    // the Plan and Landings say it too; the hash stays for the pages it doesn't know.
    if (page === 'needs' || page === 'plan' || page === 'landings') url.searchParams.set('view', page)
    const hash = new URLSearchParams({ page })
    if (ticket) hash.set('ticket', ticket.id)
    url.hash = hash.toString()
  }
  return url
}

/// `workspaceUrl`, as a link is written.
export const workspaceHref = (runner: string, route: Route): URL => links.readable(workspaceUrl(runner, route))

export class WorkspaceHistory {
  private readonly listeners = new AbortController()
  private parent = false
  private leaving = false
  route: Route

  constructor(
    private readonly scope: string,
    private readonly runner: string,
    private readonly fallback: Route,
    private readonly resolve: (route: Route) => Route,
    private readonly show: (route: Route) => void,
  ) {
    const restored = this.read()
    this.parent = !!restored?.parent
    this.route = resolve(restored?.route ?? this.linked())
    this.write(false)
    window.addEventListener('popstate', () => {
      if (linkedRunner() && linkedRunner() !== this.runner) return location.reload()
      this.leaving = false
      const restored = this.read()
      this.parent = !!restored?.parent
      this.route = resolve(restored?.route ?? this.linked())
      this.show(this.route)
    }, { signal: this.listeners.signal })
  }

  navigate(route: Route, parent = false, replace = false): void {
    route = this.resolve(route)
    if (JSON.stringify(this.route) === JSON.stringify(route)) return
    this.route = route
    this.leaving = false
    this.parent = parent
    this.write(!replace)
    this.show(route)
  }

  leave(): void {
    if (this.leaving) return
    // Closing follows the browser's actual history when the entry has a parent.
    if (this.parent) {
      this.leaving = true
      history.back()
    } else this.navigate({ space: this.route.space, page: this.route.tab, tab: this.route.tab })
  }

  stop(): void { this.listeners.abort() }

  private read(): { route: Route; parent: boolean } | null {
    const value = history.state
    return value?.workspaceScope === this.scope ? value : null
  }

  private linked(): Route {
    const params = links.here().searchParams
    const space = params.get('workspace') ?? this.fallback.space
    if (params.get('view') === 'needs') return { space, page: 'needs', tab: 'needs' }
    if (params.get('view') === 'plan') return { space, page: 'plan', tab: 'plan' }
    if (params.get('view') === 'landings') return { space, page: 'landings', tab: 'board' }
    if (params.get('view') === 'board') {
      const boardTask = params.get('ticket') ?? undefined
      // A link from before ov-1757 names a ticket's changes or files by `review`.
      const boardTab = params.get('tab') ?? (boardTask ? params.get('review') : null) ?? undefined
      const boardAgent = (boardTask && params.get('agent')) || undefined
      return { space, page: 'board', tab: 'board', boardTask, boardTab, boardAgent }
    }
    return { ...this.fallback, space, terminal: params.get('terminal') ?? undefined, worktree: params.get('worktree') ?? undefined }
  }

  private write(push: boolean): void {
    const url = workspaceUrl(this.runner, this.route)
    // `depth` is the frame's count of its own pushes (glacier/shell/navigator.ts):
    // an entry this writes keeps it, so Back inside the app still knows how deep it is.
    const depth = ((history.state as { depth?: number } | null)?.depth ?? 0) + (push ? 1 : 0)
    // Where a ticket's review stands on this entry (ticket-review.ts) outlives the reload that writes it again.
    const review = !push && this.route.boardTask ? (history.state as { review?: unknown } | null)?.review : undefined
    const state = { workspaceScope: this.scope, route: this.route, parent: this.parent, depth, ...(review ? { review } : {}) }
    moveUrl(state, url, push)
  }
}
