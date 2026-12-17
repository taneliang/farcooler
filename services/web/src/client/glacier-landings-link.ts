/// The Landings page's reads over a runner (ov-1759; ov-1754's data plan):
/// what `runnerLink` answers for a `landings` topic.
///
/// - The newest landings are read once (`landing.list`, ov-1765): one page,
///   which the runner keeps under 48 KB, with whatever is still open or stuck.
/// - After that a change costs no read: `landing_changed` carries the whole
///   landing, and `hear` takes it. Of two copies the higher `version` stands,
///   whichever way it came.
/// - Older days are read a page at a time as the list nears its end.
/// - Only a repair made here (`again`) and events that were missed (`forget`)
///   read the newest page again.
///
/// Every landing is projected by the core (`glacierLandings`) when it
/// changes, and all of them when the day turns: the browser adds the day and
/// the clock time, which only it knows.

import { startOfDay, type Page, type TopicRead } from './glacier/app'

type Changes = TopicRead['changes']
type Put<K extends 'landingRow' | 'landing'> = NonNullable<NonNullable<Changes[K]>['put']>[number]

/// What of `landing_entry_json` the link reads. The rest is the core's.
interface Landing { id: string; version: number; state_since: number; landed_at: number | null }

export interface LandingsRunner {
  workflow_call?(method: string, args: string): Promise<string>
}

/// The first page, and each older one. The runner ends either at 48 KB.
const PAGE = 50

interface Held {
  landings: Map<string, Landing>
  rows: Map<string, Put<'landingRow'>>
  lines: Map<string, Put<'landing'>>
  day: number
  /// Where the next older page starts; undefined before the first page.
  more: string | null | undefined
  /// The newest page is in, and stands.
  read: boolean
  /// Gone from the page since it was last told.
  gone: Set<string>
}

const two = (n: number): string => String(n).padStart(2, '0')
const dayOf = (at: Date): string => `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`

export class LandingsLink {
  private readonly held = new Map<string, Held>()

  constructor(
    private readonly runner: LandingsRunner,
    private readonly core: ((request: string) => string) | undefined,
    private readonly today: () => number = startOfDay,
  ) {}

  /// `json` is an event's: take the landing it carries.
  hear(json: string): void {
    if (!json.includes('"landing_changed"')) return
    const event = JSON.parse(json) as { kind?: string; workspace?: string; landing?: Landing | null }
    const held = event.kind === 'landing_changed' && event.workspace ? this.held.get(event.workspace) : undefined
    if (held && event.landing) this.take(event.workspace!, held, [event.landing])
  }

  /// Events were missed, so nothing held is known to be current.
  forget(): void {
    this.held.clear()
  }

  /// The newest page is to be read again: a repair may have moved it with no event (an older runner's cancel).
  again(workspace: string): void {
    const held = this.held.get(workspace)
    if (held) held.read = false
  }

  /// Everything held, asking the runner only when the newest page isn't in.
  async read(workspace: string): Promise<TopicRead> {
    let held = this.held.get(workspace)
    if (!held) this.held.set(workspace, held = { landings: new Map(), rows: new Map(), lines: new Map(), day: this.today(), more: undefined, read: false, gone: new Set() })
    if (!held.read) {
      // What was held before asking is either in the answer or gone; what an event brings meanwhile is newer than it.
      const before = new Map(held.landings)
      const page = await this.page(workspace, null)
      if (held.more === undefined) held.more = page.next
      else {
        const still = new Set(page.landings.map(landing => landing.id))
        // With an older page to come, the answer speaks only for what is newer than its cursor.
        const oldest = page.next ? Number(page.next.split(':')[0]) : -Infinity
        for (const [id, landing] of before) {
          if (!still.has(id) && landing.state_since > oldest && held.landings.get(id) === landing) this.drop(held, id)
        }
      }
      held.read = true
      this.take(workspace, held, page.landings)
    }
    return this.told(workspace, held)
  }

  /// What is held, projected again if the day has turned.
  local(workspace: string): TopicRead | null {
    const held = this.held.get(workspace)
    return held?.read ? this.told(workspace, held) : null
  }

  async older(workspace: string, before: string): Promise<Page> {
    const page = await this.page(workspace, before)
    const held = this.held.get(workspace)
    if (!held) return { changes: {}, more: null }
    this.take(workspace, held, page.landings)
    held.more = page.next
    const ids = page.landings.map(landing => landing.id)
    const of = <T>(all: Map<string, T>): T[] => ids.flatMap(id => all.get(id) ?? [])
    return { changes: { landingRow: { put: of(held.rows) }, landing: { put: of(held.lines) } }, more: page.next }
  }

  private async page(workspace: string, before: string | null): Promise<{ landings: Landing[]; next: string | null }> {
    if (!this.runner.workflow_call || !this.core) return { landings: [], next: null }
    const { landings, next } = JSON.parse(await this.runner.workflow_call('landing.list', JSON.stringify({ workspace, before, limit: PAGE }))) as { landings: Landing[]; next?: string | null }
    return { landings, next: next ?? null }
  }

  private told(workspace: string, held: Held): TopicRead {
    if (this.today() !== held.day) this.project(workspace, held, [...held.landings.values()])
    const drop = [...held.gone]
    held.gone.clear()
    const gone = drop.length ? { drop } : {}
    return { changes: { landingRow: { put: [...held.rows.values()], ...gone }, landing: { put: [...held.lines.values()], ...gone } }, more: held.more ?? null }
  }

  private take(workspace: string, held: Held, landings: Landing[]): void {
    const news = landings.filter(landing => landing.version > (held.landings.get(landing.id)?.version ?? -1))
    for (const landing of news) held.landings.set(landing.id, landing)
    // One that is over stays among the landings, so an older copy of it can't bring it back.
    if (news.length) this.project(workspace, held, news)
  }

  private drop(held: Held, id: string): void {
    held.landings.delete(id)
    if (held.rows.delete(id)) held.gone.add(id)
    held.lines.delete(id)
  }

  private project(workspace: string, held: Held, landings: Landing[]): void {
    if (!this.core) return
    const day = this.today()
    if (day !== held.day) {
      held.day = day
      landings = [...held.landings.values()]
    }
    const said = landings.map(landing => {
      const at = new Date(landing.landed_at ?? landing.state_since)
      return { ...landing, day: dayOf(at), clock: `${two(at.getHours())}:${two(at.getMinutes())}` }
    })
    const { changes } = JSON.parse(this.core(JSON.stringify({ workspace, today: dayOf(new Date(day)), landings: said }))) as { changes: Changes }
    for (const row of changes.landingRow?.put ?? []) {
      held.rows.set(row.id, row)
      held.gone.delete(row.id)
    }
    for (const id of changes.landingRow?.drop ?? []) if (held.rows.delete(id)) held.gone.add(id)
    for (const line of changes.landing?.put ?? []) held.lines.set(line.id, line)
    for (const id of changes.landing?.drop ?? []) held.lines.delete(id)
  }
}
