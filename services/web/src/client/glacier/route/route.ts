/// URL state (ARCHITECTURE.md, "Where state lives"): which screen, which
/// workspace, which ticket is open and the Board's tab live in the URL and
/// nowhere else, so a reload, a link and Back all land on the same thing.
/// The store never copies them; a screen reads them with `parseRoute`.

export type Screen = 'needs' | 'board' | 'plan' | 'landings'

export interface Route {
  workspace: string | null
  screen: Screen
  /// The ticket open on top of the screen.
  ticket: string | null
  /// The Board's tab.
  tab: 'active' | 'backlog' | 'done'
}

const SCREENS: readonly Screen[] = Object.freeze(['needs', 'board', 'plan', 'landings'] as const)
const TABS: readonly Route['tab'][] = Object.freeze(['active', 'backlog', 'done'] as const)

export function parseRoute(url: URL): Route {
  const params = url.searchParams
  const screen = params.get('view') as Screen | null
  const tab = params.get('tab') as Route['tab'] | null
  return {
    workspace: params.get('workspace'),
    screen: screen && SCREENS.includes(screen) ? screen : 'board',
    ticket: params.get('ticket'),
    tab: tab && TABS.includes(tab) ? tab : 'active',
  }
}

/// `route` written into `base`'s query, keeping every other parameter.
export function routeUrl(base: URL, route: Route): URL {
  const url = new URL(base.href)
  const params = url.searchParams
  const set = (name: string, value: string | null, fallback?: string) => {
    if (value === null || value === fallback) params.delete(name)
    else params.set(name, value)
  }
  set('workspace', route.workspace)
  set('view', route.screen)
  set('ticket', route.ticket)
  set('tab', route.tab, 'active')
  return url
}
