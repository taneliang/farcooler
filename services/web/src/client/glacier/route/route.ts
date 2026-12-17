/// URL state (ARCHITECTURE.md, "Where state lives"): which screen, which
/// workspace, which ticket is open and the Board's tab live in the URL and
/// nowhere else, so a reload, a link and Back all land on the same thing.
/// The store never copies them; a screen reads them with `parseRoute`.

/// `home` is the orchestrator on the phone, where it is the home screen
/// (ov-1751 §3). A desktop window has no such page and shows the Board.
export type Screen = 'home' | 'needs' | 'board' | 'plan' | 'landings'

export interface Route {
  workspace: string | null
  screen: Screen
  /// The ticket open on top of the screen.
  ticket: string | null
  /// The Board's tab, or with a ticket open its tab, by the core's id; null for the first.
  tab: string | null
  /// The agent the open ticket shows, by its terminal, when one was asked for (a ticket can have several); null for
  /// the page's own choice (`agentOfTicket`). Only with a ticket.
  agent: string | null
}

export const SCREENS: readonly Screen[] = Object.freeze(['home', 'needs', 'board', 'plan', 'landings'] as const)

/// The route in `url`; `fallback` is the screen when the URL names none (the
/// Board on a desktop, the orchestrator on the phone).
export function parseRoute(url: URL, fallback: Screen = 'board'): Route {
  const params = url.searchParams
  const screen = params.get('view') as Screen | null
  return {
    workspace: params.get('workspace'),
    screen: screen && SCREENS.includes(screen) ? screen : fallback,
    ticket: params.get('ticket'),
    tab: params.get('tab'),
    agent: params.get('ticket') ? params.get('agent') : null,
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
  set('agent', route.ticket === null ? null : route.agent)
  return url
}
