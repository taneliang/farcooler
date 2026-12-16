/// The runner's tickets, as the terminals ask about them (ov-1613). Reading
/// every board is the costly part, so one read serves every pane and many
/// questions; the Rust core does the matching (`ticketHits`).

import { links } from './readable-links'

export interface Hit {
  /// Which of the lines asked about, and where in it, in UTF-16 units.
  line: number
  start: number
  length: number
  key: string
  title: string
  status: string | null
  workspace: string
  task: string
}

export interface TicketRunner {
  ticketIndex(): Promise<string>
}

/// A read answers as it is for this long.
const FRESH_MS = 30_000
/// Past that it still answers, while another read runs, until it is this old.
const USABLE_MS = 5 * 60_000

export class TicketBook {
  private held: { runner: TicketRunner; index: string; at: number } | null = null
  private reading: { runner: TicketRunner; index: Promise<string> } | null = null

  constructor(
    private readonly runner: () => TicketRunner | null,
    private readonly find: (index: string, lines: string[]) => string,
    private readonly now: () => number = Date.now,
  ) {}

  /// The tickets named in `lines`.
  async hits(lines: string[]): Promise<Hit[]> {
    const hits = JSON.parse(this.find(await this.index(), lines)) as Hit[]
    for (const hit of hits) links.ticket(hit.task, hit.key)
    return hits
  }

  private async index(): Promise<string> {
    const runner = this.runner()
    if (!runner) throw new Error('closed')
    const held = this.held?.runner === runner ? this.held : null
    const age = held ? this.now() - held.at : Infinity
    if (held && age < FRESH_MS) return held.index
    const next = this.read(runner)
    if (!held || age >= USABLE_MS) return next
    next.catch(() => {})
    return held.index
  }

  private read(runner: TicketRunner): Promise<string> {
    if (this.reading?.runner === runner) return this.reading.index
    const index = runner.ticketIndex().then(index => {
      this.held = { runner, index, at: this.now() }
      return index
    }).finally(() => {
      if (this.reading?.index === index) this.reading = null
    })
    this.reading = { runner, index }
    return index
  }
}
