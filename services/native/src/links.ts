/// Which link opens which screen. `checks` are the test setup's screens
/// (test-setup/), which only a test build has: in a normal build a link to one
/// (`device?run=1`) names no screen, and React Navigation leaves the app where
/// it is (ov-2044).

export function linkPaths(checks: readonly { name: string; path: string }[]): Record<string, string> {
  return {
    Home: '', Needs: 'needs', Board: 'board', Landings: 'landings', Runner: 'runner', Account: 'account', Ticket: 'ticket/:id',
    ...Object.fromEntries(checks.map(check => [check.name, check.path])),
  }
}

/// A link to the orchestrator. It is the frame's pane, not a screen of the
/// stack (ov-2025), so the app opens it itself and the page under it stays.
export const isOrchestrator = (url: string | null): boolean => !!url && /^[^:]+:\/\/(?:[^/?#]*\/)?orchestrator\/?(?:[?#]|$)/.test(url)
