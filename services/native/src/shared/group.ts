/// A group of rows, natively (ov-2092): an inset card on iOS with a hairline
/// between rows, and on Android Material's cards, close together, with the
/// outer corners round. Each row draws its own part of it, so a list of any
/// length can be drawn a screen at a time. The web's rows are glacier.css's.

import { StyleSheet } from 'react-native'

import { space, type Theme } from './theme'

/// The status dot's width and the space after it: where a row's words start in its card.
const WORDS = 10 + space['3']

const make = (t: Theme) => {
  const part = (first: boolean, last: boolean) => {
    const top = first ? t.radius.group : t.list.corner
    const foot = last ? t.radius.group : t.list.corner
    return {
      marginHorizontal: t.edge, marginBottom: last ? 0 : t.list.gap, overflow: 'hidden' as const, backgroundColor: t.bgCard,
      borderTopLeftRadius: top, borderTopRightRadius: top, borderBottomLeftRadius: foot, borderBottomRightRadius: foot,
    }
  }
  return StyleSheet.create({
    middle: part(false, false), first: part(true, false), last: part(false, true), only: part(true, true),
    line: { position: 'absolute', bottom: 0, left: space['4'] + WORDS, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: t.border },
  })
}
type Group = ReturnType<typeof make>
const cache = new WeakMap<Theme, Group>()
const groupFor = (theme: Theme): Group => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

/// A row's part of its group's card.
export const partOf = (t: Theme, first: boolean, last: boolean): object => groupFor(t)[first ? last ? 'only' : 'first' : last ? 'last' : 'middle']
/// The line under a row, or null where it has none.
export const lineUnder = (t: Theme, last: boolean): object | null => t.list.line && !last ? groupFor(t).line : null

/// The longest answer that has half the card's width, in characters: all of it is on one line there.
const SHORT = 12
/// Whether a question's answers go two to a line. If any is long, or the person's text is large, each has a line of its own.
export const inPairs = (labels: readonly string[], fontScale: number): boolean => fontScale <= 1.3 && labels.every(label => label.length <= SHORT)
