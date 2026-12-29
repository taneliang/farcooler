/// Which of a list's rows are near the screen (ov-2205). A list makes rows a long way past its view, and what a row has to
/// read from the runner, a picture, waits until the person is nearly there. KeptList says which rows are in view.

import { createContext, useContext, useSyncExternalStore } from 'react'

/// Rows past each end of the view that are near it: a picture there is asked for before it is scrolled to.
const PAST = 3

export class Near {
  private rows: ReadonlySet<string> = new Set()
  private readonly hearers = new Set<() => void>()

  readonly hear = (hearer: () => void): (() => void) => {
    this.hearers.add(hearer)
    return () => { this.hearers.delete(hearer) }
  }
  has(line: string): boolean { return this.rows.has(line) }

  /// The rows in view, by their places in `lines`. None is a list that isn't laid out, and says nothing.
  seen(lines: readonly string[], places: readonly number[]): void {
    if (!places.length) return
    this.rows = new Set(lines.slice(Math.max(0, Math.min(...places) - PAST), Math.max(...places) + PAST + 1))
    for (const hearer of [...this.hearers]) hearer()
  }
}

/// The row this is drawn in.
export const NearRow = createContext<{ near: Near; line: string } | null>(null)

const never = (): (() => void) => () => {}
/// Whether that row is near the screen. What is in no list always is.
export function useNear(): boolean {
  const row = useContext(NearRow)
  const is = (): boolean => !row || row.near.has(row.line)
  return useSyncExternalStore(row?.near.hear ?? never, is, is)
}
