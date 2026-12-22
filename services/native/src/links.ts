/// Which link opens which screen. `checks` are the test setup's screens
/// (test-setup/), which only a test build has: in a normal build a link to one
/// (`device?run=1`) names no screen, and React Navigation leaves the app where
/// it is (ov-2044).

export function linkPaths(checks: readonly { name: string; path: string }[]): Record<string, string> {
  return {
    Home: '', Needs: 'needs', Orchestrator: 'orchestrator', Board: 'board', WebBoard: 'web-board', Runner: 'runner', Ticket: 'ticket/:key',
    ...Object.fromEntries(checks.map(check => [check.name, check.path])),
  }
}
