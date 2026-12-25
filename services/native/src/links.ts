/// Which link opens which screen, and the tab it is on. `checks` are the test
/// setup's screens (test-setup/), which only a test build has: in a normal
/// build a link to one (`device?run=1`) names no screen, and React Navigation
/// leaves the app where it is (ov-2044).

import { ROOTS, type PageTab } from './wiring/tab-names'

type Paths = Record<PageTab, { initialRouteName: string; screens: Record<string, string> }>

/// A link to a page inside a tab has the tab's first page under it, for Back.
const tab = (of: PageTab, screens: Record<string, string>): Paths[PageTab] => ({ initialRouteName: ROOTS[of], screens })

export function linkPaths(checks: readonly { name: string; path: string }[]): Paths {
  return {
    HomeTab: tab('HomeTab', { Home: 'home', Plan: 'plan', Runner: 'runner', Account: 'account', ...Object.fromEntries(checks.map(check => [check.name, check.path])) }),
    NeedsTab: tab('NeedsTab', { Needs: 'needs' }),
    BoardTab: tab('BoardTab', { Board: 'board', Ticket: 'ticket/:id' }),
    LandingsTab: tab('LandingsTab', { Landings: 'landings' }),
  }
}

/// The same, to write the address of where the app is: a ticket opens on the tab it was opened from, and its address is one.
export function addressPaths(checks: readonly { name: string; path: string }[]): Paths {
  const paths = linkPaths(checks)
  for (const each of ['HomeTab', 'NeedsTab', 'LandingsTab'] as const) paths[each].screens.Ticket = paths.BoardTab.screens.Ticket
  return paths
}

/// A link to the orchestrator. It is the frame's pane, not a screen of a
/// stack (ov-2025), so the app opens it itself and the page beside it stays.
export const isOrchestrator = (url: string | null): boolean => !!url && /^[^:]+:\/\/(?:[^/?#]*\/)?orchestrator\/?(?:[?#]|$)/.test(url)
