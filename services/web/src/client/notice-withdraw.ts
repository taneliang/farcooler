/// A notification already handled here comes off the lock screen (ov-1926).
///
/// The service worker (web-push-worker.ts) puts on each needs-you
/// notification the items it names, as `{runner, id}`: the runner this
/// browser knows it by and the item's `NeedsYouItem.id`. Each time the page
/// reads Needs You it hands the lists it read here, and a notification whose
/// every item is on a runner just read and gone from its list is closed. One
/// with an item on a runner that wasn't read, or still listed, stays.
///
/// News is on no list, so it is handled once the page it opens is read here:
/// "Main is red" with its workspace's Landings, and a landing with those or
/// its ticket. An orchestrator's finished turn is handled once its pane is on
/// screen here (`paneOnShow`): the frame keeps the orchestrator's thread open
/// while the pane is folded or behind another tab, so a read of it isn't enough.

export interface ReadList {
  /// The runner's id, as the page's grants name it.
  runner: string
  ids: readonly string[]
}

interface Shown {
  data?: unknown
  close(): void
}

interface Registration {
  getNotifications(): Promise<readonly Shown[]>
}

function itemsOf(data: unknown): { runner: string; id: string }[] {
  const items = (data as { items?: unknown } | null)?.items
  return Array.isArray(items) ? items.filter((i): i is { runner: string; id: string } => typeof i?.runner === 'string' && typeof i?.id === 'string') : []
}

/// Close each notification `over` says is. Quiet when this browser can't say.
async function withdraw(over: (data: unknown) => boolean, registration?: Promise<Registration | undefined>): Promise<number> {
  try {
    const found = await (registration ?? (navigator.serviceWorker?.getRegistration() as Promise<Registration | undefined> | undefined))
    if (!found?.getNotifications) return 0
    let closed = 0
    for (const shown of await found.getNotifications()) {
      if (over(shown.data)) {
        shown.close()
        closed += 1
      }
    }
    return closed
  } catch {
    return 0
  }
}

/// Close what `lists` show is handled.
export async function withdrawHandled(lists: readonly ReadList[], registration?: Promise<Registration | undefined>): Promise<number> {
  if (!lists.length) return 0
  const read = new Map(lists.map(list => [list.runner, new Set(list.ids)]))
  return withdraw(data => {
    const items = itemsOf(data)
    return items.length > 0 && items.every(item => read.get(item.runner)?.has(item.id) === false)
  }, registration)
}

/// What the page just read on `runner`: a ticket, a workspace's Landings, or a
/// terminal's pane.
export type Seen = { runner: string; ticket: string } | { runner: string; workspace: string } | { runner: string; terminal: string }

/// Close the news `seen` shows was read.
export async function withdrawSeen(seen: Seen, registration?: Promise<Registration | undefined>): Promise<number> {
  if (!seen.runner) return 0
  return withdraw(data => {
    const { landed, red, pane } = (data ?? {}) as { landed?: unknown; red?: { runner?: unknown; workspace?: unknown }; pane?: { runner?: unknown; terminal?: unknown } }
    if ('terminal' in seen) return !!pane && pane.runner === seen.runner && pane.terminal === seen.terminal
    if (red) return 'workspace' in seen && red.runner === seen.runner && red.workspace === seen.workspace
    return Array.isArray(landed) && landed.length > 0
      && landed.every(l => l?.runner === seen.runner && ('ticket' in seen ? l.ticket === seen.ticket : l.workspace === seen.workspace))
  }, registration)
}

/// `terminal`'s pane is on show here until the returned function is called:
/// take its finished turn down now, when the page comes back to the front,
/// and as the pane or the page is left, for one that came meanwhile.
export function paneOnShow(
  runner: string,
  terminal: string,
  page: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document,
  registration?: () => Promise<Registration | undefined>,
): () => void {
  const seen = (): void => void withdrawSeen({ runner, terminal }, registration?.())
  const inFront = (): void => { if (page.visibilityState === 'visible') seen() }
  inFront()
  page.addEventListener('visibilitychange', seen)
  return () => {
    page.removeEventListener('visibilitychange', seen)
    inFront()
  }
}
