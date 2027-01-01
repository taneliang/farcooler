/// What a workspace is called (ov-2242, docs/app-navigation.md). Every repository starts with one named "Main", which
/// says nothing in a list of chats, so that one goes by its repository's name. Only where two would read the same does a
/// second line say what differs. The app's Workspaces reads this (chats.ts, ov-2246); the web still draws the core's labels
/// (`workspace_labels` in crates/client/src/work_view.rs).

export interface Named {
  readonly id: string
  readonly name: string
  /// The repository's name, and the runner's.
  readonly repository: string
  readonly runner: string
  /// The ticket prefix ("ov"), the only one on its runner.
  readonly prefix: string
}

export interface Called {
  readonly name: string
  /// What tells it from another of the same name; null when none has it.
  readonly detail: string | null
}

const MAIN = 'Main'

const nameOf = ({ name, repository }: Named): string => {
  const own = name.trim()
  return (own && own !== MAIN ? own : repository.trim() || own) || 'Workspace'
}

/// Each workspace's name by its id. Two of one name are told apart by their repository, else their runner, else their
/// ticket prefix: the first that differs, and the next as well where some are still the same.
export function workspaceNames(workspaces: readonly Named[]): Map<string, Called> {
  const alike = new Map<string, Named[]>()
  for (const each of workspaces) alike.set(nameOf(each), [...(alike.get(nameOf(each)) ?? []), each])
  const called = new Map<string, Called>()
  for (const [name, those] of alike) {
    const details = those.map((): string[] => [])
    const apart = (): boolean => new Set(details.map(said => said.join(' · '))).size === those.length
    for (const what of ['repository', 'runner', 'prefix'] as const) {
      if (apart() || new Set(those.map(each => each[what])).size === 1) continue
      those.forEach((each, i) => { if (each[what].trim()) details[i].push(each[what].trim()) })
    }
    those.forEach(({ id }, i) => called.set(id, { name, detail: details[i].join(' · ') || null }))
  }
  return called
}
