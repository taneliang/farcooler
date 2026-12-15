/// What the person pasted of the old chat's message box (ov-1739), kept with
/// its saved draft. The ranges themselves are the Glacier composer's
/// (`glacier/components/composer/pasted.ts`); this adds only how a draft in
/// local storage holds them.

import { Pasted as Ranges } from './glacier/app'

export { isPaste, type Selection } from './glacier/app'

export class Pasted extends Ranges {
  /// `saved` is what `save` gave for a draft of `text`; another text's, or
  /// anything unreadable, marks nothing.
  constructor(text = '', saved = '') {
    super(text, read(saved, text.length))
  }

  save(): string {
    return this.held.length ? JSON.stringify({ length: this.length, ranges: this.held.map(r => [r.start, r.end]) }) : ''
  }
}

function read(saved: string, length: number): { start: number; end: number }[] {
  try {
    const kept = JSON.parse(saved) as { length: number; ranges: [number, number][] }
    return kept.length === length ? kept.ranges.map(([start, end]) => ({ start, end })) : []
  } catch {
    return []
  }
}
