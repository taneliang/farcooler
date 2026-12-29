/// The five tabs (ov-2091), and which of the app's screens each starts at. Five is iOS's limit, and Material's, so a
/// screen that isn't here is reached from Home: Plan, the runner, Account and this device (ov-2095). No React Native here, so the links' test
/// reads it too.

import type { TabName } from '../shared/icons'

/// The page each tab but the orchestrator's starts at.
export const ROOTS = { HomeTab: 'Home', NeedsTab: 'Needs', BoardTab: 'Board', LandingsTab: 'Landings' } as const
export type PageTab = keyof typeof ROOTS
export type TabId = 'Orchestrator' | PageTab
export const PAGE_TABS = Object.keys(ROOTS) as PageTab[]

/// A tab's icon, and its id in our own bar (screens/AppNav.tsx).
export const TABS = {
  Orchestrator: { icon: 'orchestrator', nav: 'orchestrator' }, HomeTab: { icon: 'home', nav: 'Home' }, NeedsTab: { icon: 'needs', nav: 'Needs' }, BoardTab: { icon: 'board', nav: 'Board' },
  LandingsTab: { icon: 'landings', nav: 'Landings' },
} as const satisfies Record<TabId, { icon: TabName; nav: string }>
export type NavId = (typeof TABS)[TabId]['nav']

export const tabOf = (nav: string): TabId | undefined => (Object.keys(TABS) as TabId[]).find(tab => TABS[tab].nav === nav)

/// A tab's name, on the bar and to VoiceOver and TalkBack: the core's words.
export function tabTitles(words: { screens: Record<'home' | 'needs' | 'board' | 'landings', string>; orchestrator: string }): Record<TabId, string> {
  const { home, needs, board, landings } = words.screens
  return { Orchestrator: words.orchestrator, HomeTab: home, NeedsTab: needs, BoardTab: board, LandingsTab: landings }
}

/// Which tabs there are. Docked beside the page, the orchestrator needs none. iOS's bar then loses it. Android's can't
/// lose or gain one while the app runs (ov-2120): it is hidden there instead, with ours at the side.
export const tabsFor = (docked: boolean, canGo: boolean): TabId[] => docked && canGo ? [...PAGE_TABS] : ['Orchestrator', ...PAGE_TABS]

interface State { index?: number; routes: readonly { key?: string; name: string; state?: State; params?: object }[] }

/// The route a page's sheet is on, over it (screens/sheet.tsx). It is no page: where the app is, is the page under it.
export const SHEET = 'Sheet'
export const shownRoute = (state: State | undefined): State['routes'][number] | undefined =>
  state?.routes.slice(0, (state.index ?? state.routes.length - 1) + 1).filter(route => route.name !== SHEET).at(-1)

/// The tab showing, the page on it, whether that is the tab's first with no sheet over it, and its route's key: two tabs
/// can each have a ticket open. A page not drawn yet has no key.
export function placeOf(state: State | undefined): { tab: TabId; page: string; root: boolean; key?: string; params?: object } | null {
  const route = state?.routes[state.index ?? state.routes.length - 1]
  if (!route) return null
  const tab = route.name as TabId
  if (tab === 'Orchestrator') return { tab, page: tab, root: true }
  // A tab not drawn yet has no stack, only what it was asked for.
  const inside = shownRoute(route.state)
  const sheet = inside !== route.state?.routes[route.state.index ?? route.state.routes.length - 1]
  const page = inside?.name ?? (route.params as { screen?: string } | undefined)?.screen ?? ROOTS[tab]
  return { tab, page, root: page === ROOTS[tab] && !sheet, key: inside?.key, params: inside?.params }
}

/// Where what was opened starts in a tab's stack: over the first page and any sheet of its. -1 with nothing open.
export const openedAt = (routes: readonly { name: string }[]): number => routes.findIndex(({ name }, i) => i > 0 && name !== SHEET)

/// The same state with no sheets in it, for its address: a sheet has none.
export function withoutSheets(state: State): State {
  const routes = state.routes.map(route => route.state ? { ...route, state: withoutSheets(route.state) } : route)
  const kept = routes.filter(route => route.name !== SHEET)
  return kept.length === routes.length ? { ...state, routes } : { ...state, routes: kept, index: kept.indexOf(shownRoute({ ...state, routes })!) }
}
