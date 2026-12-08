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
  /// The Board's tab, by the core's id; null for its first.
  tab: string | null
}

const SCREENS: readonly Screen[] = Object.freeze(['needs', 'board', 'plan', 'landings'] as const)

export function parseRoute(url: URL): Route {
  const params = url.searchParams
  const screen = params.get('view') as Screen | null
  return {
    workspace: params.get('workspace'),
    screen: screen && SCREENS.includes(screen) ? screen : 'board',
    ticket: params.get('ticket'),
    tab: params.get('tab'),
  }
}

/// `route` written into `base`'s query, keeping every other parameter.
export function routeUrl(base: URL, route: Route): URL {
  const url = new URL(base.href)
  const params = url.searchParams
  const set = (name: string, value: string | null) => {
    if (value === null) params.delete(name)
    else params.set(name, value)
  }
  set('workspace', route.workspace)
  set('view', route.screen)
  set('ticket', route.ticket)
  set('tab', route.tab)
  return url
}
