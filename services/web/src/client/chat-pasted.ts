/// What of the message box's words the person pasted (ov-1739). The runner
/// types the rest into the agent, so it arrives as the person's typing; what
/// was pasted goes in as a paste, which the agent marks as one.
///
/// Held as ranges of the box's text, moved along by each edit: typing inside a
/// paste leaves it a paste, and writing over the whole of one forgets it.

interface Range {
  start: number
  end: number
}

/// Where the box's selection was before an edit.
export interface Selection {
  start: number
  end: number
}

/// Whether an `input` event of this type put words in from somewhere else.
export function isPaste(inputType: string): boolean {
  return inputType.startsWith('insertFromPaste') || inputType === 'insertFromDrop' || inputType === 'insertFromYank'
}

export class Pasted {
  private ranges: Range[] = []

  /// `saved` is what `save` gave for a draft of `text`.
  constructor(private text = '', saved = '') {
    try {
      const kept = JSON.parse(saved) as { length: number; ranges: [number, number][] }
      if (kept.length === text.length) this.ranges = kept.ranges.map(([start, end]) => ({ start, end }))
    } catch {}
  }

  /// The box now reads `value`. `from` is the selection the edit replaced, if
  /// known, and `pasted` whether what went there was pasted.
  edited(value: string, from?: Selection, pasted = false): void {
    const { start, end, inserted } = change(this.text, value, from)
    this.text = value
    const moved = inserted - (end - start)
    const next: Range[] = []
    for (const r of this.ranges) {
      if (end <= r.start) next.push({ start: r.start + moved, end: r.end + moved })
      else if (start >= r.end) next.push(r)
      else if (start <= r.start && end >= r.end) continue
      else if (start >= r.start && end <= r.end) next.push({ start: r.start, end: r.end + moved })
      else if (start < r.start) next.push({ start: start + inserted, end: r.end + moved })
      else next.push({ start: r.start, end: start })
    }
    const inside = next.some(r => r.start <= start && r.end >= start + inserted)
    if (pasted && inserted > 0 && !inside) next.push({ start, end: start + inserted })
    this.ranges = next.filter(r => r.end > r.start).sort((a, b) => a.start - b.start)
  }

  /// Each paste as it stands in the box, in order.
  standing(): string[] {
    return this.ranges.map(r => this.text.slice(r.start, r.end)).filter(p => p.trim() !== '')
  }

  save(): string {
    return this.ranges.length ? JSON.stringify({ length: this.text.length, ranges: this.ranges.map(r => [r.start, r.end]) }) : ''
  }
}

/// The one replacement that turns `was` into `now`: `start..end` of `was`
/// replaced by `inserted` characters. `from` settles it where the text alone
/// can't, as when what was pasted repeats what is around it.
function change(was: string, now: string, from?: Selection): { start: number; end: number; inserted: number } {
  if (from) {
    const tail = was.length - from.end
    const inserted = now.length - from.start - tail
    if (inserted >= 0 && now.startsWith(was.slice(0, from.start)) && now.endsWith(was.slice(from.end))) return { ...from, inserted }
  }
  const most = Math.min(was.length, now.length)
  let start = 0
  while (start < most && was[start] === now[start]) start++
  let tail = 0
  while (tail < most - start && was[was.length - 1 - tail] === now[now.length - 1 - tail]) tail++
  return { start, end: was.length - tail, inserted: now.length - start - tail }
}
