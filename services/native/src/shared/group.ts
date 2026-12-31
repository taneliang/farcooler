/// A group of rows, natively (ov-2092): an inset card on iOS with a hairline
/// between rows, and on Android Material's cards, close together, with the
/// outer corners round. Each row draws its own part of it, so a list of any
/// length can be drawn a screen at a time. The web's rows are glacier.css's.

import { StyleSheet } from 'react-native'

import { isLarge } from './large'
import { space, type Theme } from './theme'

/// How wide what is before a row's words is, a status dot's box or an icon's: every list's words start on one edge.
export const MARK = 16
/// How far a dot is inside that box. A dot over words that start at the card's own side stands out by it, level with them.
export const DOT_IN = 3

/// Where a row's words start in its card: past its mark, `mark` wide, and the space after it.
export const wordsAt = (mark: number): number => space['4'] + (mark && mark + space['3'])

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
    line: { position: 'absolute', bottom: 0, left: wordsAt(MARK), right: 0, height: StyleSheet.hairlineWidth, backgroundColor: t.border },
    head: { flexDirection: 'row', gap: space['2'], paddingHorizontal: t.edge + space['4'], paddingTop: space['5'], paddingBottom: space['2'] },
    headText: { ...t.type.group, flexGrow: 1, flexShrink: 1, color: t.textMuted },
    // At the group's far side, over its rows' times.
    headCount: { ...t.type.meta, flexShrink: 0, lineHeight: t.type.group.lineHeight, color: t.textFaint, fontVariant: ['tabular-nums'] },
    emptyText: { ...t.type.title, color: t.text, textAlign: 'center' },
  })
}
type Group = ReturnType<typeof make>
const cache = new WeakMap<Theme, Group>()
const groupFor = (theme: Theme): Group => cache.get(theme) ?? (cache.set(theme, make(theme)), cache.get(theme)!)

/// A row's part of its group's card.
export const partOf = (t: Theme, first: boolean, last: boolean): object => groupFor(t)[first ? last ? 'only' : 'first' : last ? 'last' : 'middle']
/// The line under a row, or null where it has none. It starts where the row's words do: past its mark, or a `mark` of another width.
export const lineUnder = (t: Theme, last: boolean, mark = MARK): object | null => !t.list.line || last ? null : mark === MARK ? groupFor(t).line : { ...groupFor(t).line, left: wordsAt(mark) }
/// The words over a group, level with those in it: their box, the name, and how many it has. With them, what a page says
/// in place of its rows while it has none.
export const headOf = (t: Theme): Pick<Group, 'head' | 'headText' | 'headCount' | 'emptyText'> => groupFor(t)

/// The longest answer that has half the card's width, in characters: all of it is on one line there.
const SHORT = 12
/// Whether a question's answers go two to a line. If any is long, or the person's text is large, each has a line of its own.
/// The ring round the row the keyboard is on (ov-2262). An outline, so nothing moves as it comes and goes.
export const ring = (t: Theme) => ({ outlineWidth: 2, outlineColor: t.accent, outlineStyle: 'solid' as const, outlineOffset: -2 })

export const inPairs = (labels: readonly string[], fontScale: number): boolean => !isLarge(fontScale) && labels.every(label => label.length <= SHORT)
