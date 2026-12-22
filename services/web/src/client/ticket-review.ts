/// Today's review (review-screen.ts) on a ticket's Changes tab (ov-1757): its
/// files with their diffs, and the worktree's file browser. The layout is
/// unchanged; only where it hangs is new.
///
/// Where the review is (which file, which comparison, which line) rides on the
/// history entry, so a reload comes back to it and Back steps through it.

import { mountReview, type ReviewOptions, type ReviewRoute } from './review-screen'
import type { ChangesAt } from './shell/store'
import { links } from './readable-links'
import { moveUrl } from './url-moves'

type Entry = { depth?: number; review?: ReviewRoute } | null

const viewOf = (route: ReviewRoute): 'files' | 'changes' => (route.view === 'changes' ? 'changes' : 'files')

export function mountTicketReview(host: HTMLElement, at: ChangesAt, options: Omit<ReviewOptions, 'navigate' | 'resolve' | 'onPrimary'>): { again(): void; dispose(): void } {
  const body = document.createElement('div')
  host.append(body)
  const mine = at.files ? 'files' : 'changes'
  /// The entry's own place when it is of this tab's view, else the view's start.
  const here = (): ReviewRoute => {
    const kept = (history.state as Entry)?.review
    if (kept && viewOf(kept) === mine) return kept
    return at.files ? { view: 'directory', path: '' } : { view: 'changes' }
  }
  const write = (review: ReviewRoute, push: boolean): void => {
    const depth = (history.state as Entry)?.depth ?? 0
    moveUrl({ depth: depth + (push ? 1 : 0), review }, links.here(), push)
  }
  const review = mountReview(body, host, {
    ...options,
    navigate: (_ticket, route) => {
      if (viewOf(route) !== mine) return at.toTab(viewOf(route))
      review.remember()
      write(route, true)
      show()
    },
    resolve: (_ticket, route) => write(route, false),
    onPrimary: at.onPrimary,
  })
  const show = (): void => review.show(at.workspace, at.ticket, here(), at.links)
  const listeners = new AbortController()
  window.addEventListener('pagehide', () => review.remember(), { signal: listeners.signal })
  window.addEventListener('popstate', () => {
    // Another page or tab: this one is about to go.
    const params = links.here().searchParams
    if (params.get('ticket') === at.ticket && params.get('tab') === mine) show()
  }, { signal: listeners.signal })
  show()
  return {
    again: show,
    dispose() {
      listeners.abort()
      review.close()
      body.remove()
    },
  }
}
