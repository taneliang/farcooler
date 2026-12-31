/// The rows of the app's own lists (ov-2095): Home's, the Plan's, Account's and the runner's. Each is its part of its group's card
/// (shared/group.ts), under its group's head, as the shared screens' are.

import type { ReactNode } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'

import { useAge } from '@farcooler/glacier-core/select/clock'
import { age } from '../age'
import { Icon } from '../icons/Icon'
import { coded } from '../shared/coded'
import { headOf, lineUnder, MARK, partOf, ring } from '../shared/group'
import { Hand, type Handled } from '../shared/hand'
import type { IconName } from '../shared/icons'
import { useLarge } from '../shared/large'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { together } from '../shared/together'
import { LineGlyph } from './needs-kit'

/// An icon's width before a row's words, and how far it grows with the text.
const ICON = 24
const GROWS = 1.3
/// It is centred where a status dot would be, and stands out of that evenly, so every row's words start on one edge.
/// The box is as wide as the icon: Android cuts off what is past an icon's own.
const iconBox = (fontScale: number): { width: number; marginHorizontal: number } => {
  const width = Math.ceil(ICON * Math.min(GROWS, Math.max(1, fontScale)))
  return { width, marginHorizontal: (MARK - width) / 2 }
}

export function Head({ title, note }: { title: string; note?: string | number }): ReactNode {
  const s = headOf(useTheme())
  return (
    <View accessible accessibilityRole="header" style={s.head}>
      <Text style={[s.headText, styles.shrinks]}>{title}</Text>
      {!!note && <Text style={[s.headCount, styles.shrinks]}>{note}</Text>}
    </View>
  )
}

export interface RowProps {
  /// The keyboard is on it (ov-2262).
  active?: boolean
  id?: string
  title: string
  /// A line under the title, and one more, in the color of what needs looking at.
  sub?: ReactNode
  warns?: string
  /// Its title and `sub` each end after two lines, but in large text.
  /// What is before the words: a status dot, or an icon. With neither, the words still start where the other rows' do.
  glyph?: { status: string; progress?: number }
  icon?: IconName
  /// At the row's end: words, or an age that moves with the time.
  end?: string
  since?: number
  /// What it is set to, at the row's end as `end` is, at the title's size: a settings row's "On".
  value?: string
  /// It opens a page, which iOS marks with a chevron.
  opens?: boolean
  /// On a page with no marks, its words start at the card's own side.
  bare?: boolean
  /// Its words are never cut.
  whole?: boolean
  selected?: boolean
  disabled?: boolean
  /// Its place in its group's card.
  first: boolean
  last: boolean
  onPress?(): void
  /// What a Mac's menu knows of it beside its title (shared/hand.tsx). A `title` here is used in the row's place.
  handled?: Handled
}

export function Row({ id, title, sub, warns, glyph, icon, end, value, since, opens, bare, whole, selected, disabled, first, last, active, onPress, handled }: RowProps): ReactNode {
  const t = useTheme()
  const large = useLarge()
  const most = large || whole ? undefined : 2
  const { fontScale } = useWindowDimensions()
  const said = value ?? end
  const ends = said !== undefined ? <Text style={[value === undefined ? t.type.meta : t.type.body, styles.end, !large && (value === undefined ? styles.beside : styles.set), { color: t.textMuted }]}>{said}</Text> : !!since && <Since at={since} />
  const parts = (
    <>
      <View style={styles.parts}>
        {glyph ? <LineGlyph {...glyph} /> : !icon && !bare && <View style={styles.none} />}
        {!glyph && icon && <View style={[styles.icon, iconBox(fontScale), { height: t.type.body.lineHeight * Math.max(1, fontScale) }]}><Icon of={icon} like={t.type.body} color={t.textMuted} maxFontSizeMultiplier={GROWS} /></View>}
        <View style={styles.told}>
          <View style={styles.words}>
            <Text style={[t.type.body, { color: t.text }]} numberOfLines={most}>{coded(title, t)}</Text>
            {!!sub && <Text style={[t.type.detail, { color: t.textMuted }]} numberOfLines={most}>{typeof sub === 'string' ? together(sub) : sub}</Text>}
            {!!warns && <Text style={[t.type.detail, { color: t.text }]}>{warns}</Text>}
            {large && ends}
          </View>
          {!large && ends}
        </View>
      </View>
      {/* Material's rows have none. */}
      {opens && !t.ripple && <View style={styles.chevron}><Icon of="chevron-right" like={t.type.detail} color={t.textFaint} maxFontSizeMultiplier={1.3} /></View>}
    </>
  )
  const line = [styles.line, { minHeight: t.list.row }, t.list.pad !== undefined && { paddingVertical: t.list.pad }]
  return (
    <View style={partOf(t, first, last)}>
      {onPress ? (
        <Pressable testID={id} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled, selected }} android_ripple={t.ripple ? { color: t.ripple } : undefined}
          style={({ pressed }) => [line, active && ring(t), pressed && !t.ripple && { backgroundColor: t.bgPressed }]}>{parts}<Hand what={{ title, ...handled }} open={disabled ? undefined : onPress} /></Pressable>
      ) : <View testID={id} accessible style={[line, active && ring(t)]}>{parts}</View>}
      <Under last={last} bare={bare} />
    </View>
  )
}

/// A thing to do, as a row of its own in the accent, or in red for one that ends something. Its page has no marks.
export function Act({ id, title, onPress, disabled, danger, first, last }: {
  id: string; title: string
  onPress(): void; disabled?: boolean; danger?: boolean; first: boolean; last: boolean
}): ReactNode {
  const t = useTheme()
  return (
    <View style={partOf(t, first, last)}>
      <Pressable testID={id} onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityState={{ disabled }}
        android_ripple={t.ripple ? { color: t.ripple } : undefined}
        style={({ pressed }) => [styles.line, { minHeight: t.list.row, opacity: disabled ? 0.5 : 1 }, pressed && !t.ripple && { backgroundColor: t.bgPressed }]}>
        <Text style={[t.type.body, styles.words, { color: danger ? t.dangerText : t.accentText }]}>{title}</Text>
      </Pressable>
      <Under last={last} bare />
    </View>
  )
}

/// Under a group, what explains it, level with its rows' words. `bad`: why something didn't happen.
/// A screen reader says one that is `bad` or `live` again as it changes.
export function Foot({ id, bad, live, children }: { id?: string; bad?: boolean; live?: boolean; children: ReactNode }): ReactNode {
  const t = useTheme()
  return (
    <Text testID={id} style={[t.type.detail, styles.foot, { marginHorizontal: t.edge, color: bad ? t.dangerText : t.textMuted }]}
      accessibilityLiveRegion={bad || live ? 'polite' : undefined}>{children}</Text>
  )
}

/// Between a group and one with no words over it.
export const Apart = (): ReactNode => <View style={styles.apart} />

function Under({ last, bare }: { last: boolean; bare?: boolean }): ReactNode {
  const style = lineUnder(useTheme(), last, bare ? 0 : undefined)
  return style && <View style={style} />
}

function Since({ at }: { at: number }): ReactNode {
  const t = useTheme()
  return <Text style={[t.type.meta, styles.end, { color: t.textMuted }]}>{useAge(age, at)}</Text>
}

/// What a group says while it has no rows, in the card they would be in.
export function Quiet({ children }: { children: ReactNode }): ReactNode {
  const t = useTheme()
  return <View style={[partOf(t, true, true), styles.line, { minHeight: t.list.row }]}><Text style={[t.type.body, styles.words, { color: t.textMuted }]}>{children}</Text></View>
}

const styles = StyleSheet.create({
  line: { flexDirection: 'row', alignItems: 'center', gap: space['3'], paddingHorizontal: space['4'], paddingVertical: space['2'] },
  // A mark is on the title's first line, and not between two.
  parts: { flex: 1, flexDirection: 'row', alignItems: 'flex-start', gap: space['3'] },
  none: { width: MARK },
  icon: { alignItems: 'center', justifyContent: 'center' },
  // The words, and what is at the row's end: smaller, so it goes on the title's first baseline.
  told: { flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: space['3'] },
  words: { flex: 1 },
  chevron: { alignSelf: 'center' },
  end: { fontVariant: ['tabular-nums'] },
  beside: { maxWidth: '40%' },
  // A value has the room its title leaves, so an address stays on one line; its titles are a word or a name.
  set: { flexShrink: 0, maxWidth: '70%', textAlign: 'right' },
  shrinks: { flexShrink: 1 },
  foot: { paddingHorizontal: space['4'], paddingTop: space['2'] },
  apart: { height: space['5'] },
})
