/// A notification already handled here comes off the lock screen (ov-1926).
///
/// The service worker (web-push-worker.ts) puts on each needs-you
/// notification the items it names, as `{runner, id}`: the runner this
/// browser knows it by and the item's `NeedsYouItem.id`. Each time the page
/// reads Needs You it hands the lists it read here, and a notification whose
/// every item is on a runner just read and gone from its list is closed. One
/// with an item on a runner that wasn't read, or still listed, stays.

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

/// Close what `lists` show is handled. Quiet when this browser can't say.
export async function withdrawHandled(lists: readonly ReadList[], registration?: Promise<Registration | undefined>): Promise<number> {
  try {
    const found = await (registration ?? (navigator.serviceWorker?.getRegistration() as Promise<Registration | undefined> | undefined))
    if (!found?.getNotifications || !lists.length) return 0
    const read = new Map(lists.map(list => [list.runner, new Set(list.ids)]))
    let closed = 0
    for (const shown of await found.getNotifications()) {
      const items = itemsOf(shown.data)
      if (items.length && items.every(item => read.get(item.runner)?.has(item.id) === false)) {
        shown.close()
        closed += 1
      }
    }
    return closed
  } catch {
    return 0
  }
}
