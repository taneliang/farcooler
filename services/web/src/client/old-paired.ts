/// Old-paired runners on the runners screen (ov-1582). Plain words, so this module
/// needs no wasm and a test loads it bare.

export interface OldPaired {
  name: string
  lastSeenAt: number
}

/// Runners the account paired the old way and never registered (ov-1582). The
/// relay refuses their web-session socket, so no browser reaches them, and the
/// directory above doesn't list them. They need the join command run on
/// their computer. Empty when there are none, or when the relay can't say: the
/// page then shows nothing rather than a guess.
export async function oldPairedRunners(call: (route: string, body: unknown) => Promise<{ status: number; body: any }>): Promise<OldPaired[]> {
  const answer = await call('directory/runners/old-paired', {}).catch(() => null)
  if (answer?.status !== 200 || !Array.isArray(answer.body?.runners)) return []
  return (answer.body.runners as unknown[]).flatMap(row => {
    const { name, lastSeenAt } = (row ?? {}) as Partial<OldPaired>
    return typeof name === 'string' && typeof lastSeenAt === 'number' ? [{ name, lastSeenAt }] : []
  })
}

/// What one such runner is told, said plainly: why no browser opens it, and
/// the fix.
export function oldPairedWords(name: string): string {
  return `${name} was connected before runners could be added to the web, so this browser can’t open it yet. Open it here to get the command that ${name} runs.`
}

/// Draw the old-paired list.
export function drawOldPaired(list: HTMLElement, runners: OldPaired[], way: (name: string) => HTMLElement): void {
  list.replaceChildren(
    ...runners.map(runner => {
      const item = document.createElement('li')
      const words = document.createElement('span')
      words.textContent = oldPairedWords(runner.name)
      item.append(words, way(runner.name))
      return item
    }),
  )
}
