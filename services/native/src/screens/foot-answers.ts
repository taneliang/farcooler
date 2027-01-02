/// A question's answers at the foot of the page while their own place is further down it (ov-2362): what decides when.
/// Nothing here is React: the Node tests load it.

import type { ReactNode } from 'react'

/// What is read keeps at least this much of the page: over a keyboard on a phone on its side, or at the largest text, the
/// answers leave it all of it.
const LEAST = 120

/// The page tells it how far it is scrolled and how tall it is, and the question where its answers end and what they are.
export class FootAnswers {
  /// `over` is what the page has over the view that its answers are measured from.
  private readonly over: number
  constructor(over = 0) { this.over = over }
  private y = 0
  private tall = 0
  private own = 0
  private ends: number | null = null
  private answers: ReactNode = null
  private on = false
  private readonly hears = new Set<() => void>()
  /// Asks the question where its answers are, as what is over them on the page has another size.
  measure: (() => void) | null = null

  scrolled(y: number): void { this.y = y; this.look() }
  sized(tall: number): void { if (tall !== this.tall) this.own = 0; this.tall = tall; this.look() }
  /// How much of it they take at its foot, kept until the page has another size.
  took(own: number): void { this.own = Math.max(own, this.own); this.look() }
  /// Where the answers end, from the start of the page.
  at(ends: number): void { this.ends = ends + this.over; this.look() }
  /// Null once they are off the page, as while a reply is written.
  say(answers: ReactNode): void {
    this.answers = answers
    if (answers === null) this.ends = null
    this.look(true)
  }

  subscribe = (hears: () => void): (() => void) => { this.hears.add(hears); return () => { this.hears.delete(hears) } }
  shown = (): ReactNode => this.on ? this.answers : null

  private look(anew = false): void {
    const on = !!this.answers && this.ends !== null && this.tall - this.own >= LEAST && this.ends > this.y + this.tall + 1
    if (on === this.on && !(on && anew)) return
    this.on = on
    for (const hear of [...this.hears]) hear()
  }
}
