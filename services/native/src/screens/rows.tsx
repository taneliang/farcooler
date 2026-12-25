/// The rows of the app's own lists (ov-2095): Home's and the Plan's. Each is its part of its group's card
/// (shared/group.ts), under its group's head, as the shared screens' are.

import type { ReactNode } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native'

import { useAge } from '@farcooler/glacier-core/select/clock'
import { age } from '../age'
import { Icon } from '../icons/Icon'
import { headOf, lineUnder, partOf } from '../shared/group'
import type { IconName } from '../shared/icons'
import { useLarge } from '../shared/large'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { LINE_MARK, LineGlyph } from './needs-kit'

/// An icon's width before a row's words, and how far it grows with the text.
const ICON = 24
const GROWS = 1.3
/// It is centred where a status dot would be, and stands out of that evenly, so every row's words start on one edge.
/// The box is as wide as the icon: Android cuts off what is past an icon's own.
const iconBox = (fontScale: number): { width: number; marginHorizontal: number } => {
  const width = Math.ceil(ICON * Math.min(GROWS, Math.max(1, fontScale)))
  return { width, marginHorizontal: (LINE_MARK - width) / 2 }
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
  id?: string
  title: string
  /// A line under the title, and one more, in the color of what needs looking at.
  sub?: ReactNode
  warns?: string
  /// Its words are all shown, however many lines they take. Otherwise its title and `sub` end after two.
  whole?: boolean
  /// What is before the words: a status dot, or an icon. With neither, the words still start where the other rows' do.
  glyph?: { status: string; progress?: number }
  icon?: IconName
  /// At the row's end: words, or an age that moves with the time.
  end?: string
  since?: number
  /// It opens a page, which iOS marks with a chevron.
  opens?: boolean
  /// Its place in its group's card.
  first: boolean
  last: boolean
  onPress?(): void
}

export function Row({ id, title, sub, warns, whole, glyph, icon, end, since, opens, first, last, onPress }: RowProps): ReactNode {
  const t = useTheme()
  const large = useLarge()
  const most = large || whole ? undefined : 2
  const { fontScale } = useWindowDimensions()
  const tall = !!(sub || warns || large)
  const ends = end !== undefined ? <Text style={[t.type.meta, styles.end, !large && styles.beside, { color: t.textMuted }]}>{end}</Text> : !!since && <Since at={since} />
  const parts = (
    <>
      {glyph ? <LineGlyph {...glyph} /> : !icon && <View style={styles.none} />}
      {!glyph && icon && <View style={[styles.icon, iconBox(fontScale), large && { height: t.type.body.lineHeight * fontScale }]}><Icon of={icon} like={t.type.body} color={t.textMuted} maxFontSizeMultiplier={GROWS} /></View>}
      <View style={[styles.told, tall && styles.level]}>
        <View style={styles.words}>
          <Text style={[t.type.body, { color: t.text }]} numberOfLines={most}>{title}</Text>
          {!!sub && <Text style={[t.type.detail, { color: t.textMuted }]} numberOfLines={most}>{sub}</Text>}
          {!!warns && <Text style={[t.type.detail, { color: t.text }]}>{warns}</Text>}
          {large && ends}
        </View>
        {!large && ends}
      </View>
      {/* Material's rows have none. */}
      {opens && !t.ripple && <View style={styles.chevron}><Icon of="chevron-right" like={t.type.detail} color={t.textFaint} maxFontSizeMultiplier={1.3} /></View>}
    </>
  )
  const line = [styles.line, { minHeight: t.list.row }, tall && styles.top]
  return (
    <View style={partOf(t, first, last)}>
      {onPress ? (
        <Pressable testID={id} onPress={onPress} accessibilityRole="button" android_ripple={t.ripple ? { color: t.ripple } : undefined}
          style={({ pressed }) => [line, pressed && !t.ripple && { backgroundColor: t.bgPressed }]}>{parts}</Pressable>
      ) : <View testID={id} accessible style={line}>{parts}</View>}
      <Under last={last} />
    </View>
  )
}

function Under({ last }: { last: boolean }): ReactNode {
  const style = lineUnder(useTheme(), last, LINE_MARK)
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
  // A mark is level with the title, and not between it and the words under it.
  top: { alignItems: 'flex-start' },
  none: { width: LINE_MARK },
  icon: { alignItems: 'center', justifyContent: 'center' },
  // The words, and what is at the row's end: smaller, so it goes on the title's first baseline where the row has more under it.
  told: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space['3'] },
  level: { alignItems: 'baseline' },
  words: { flex: 1 },
  chevron: { alignSelf: 'center' },
  end: { fontVariant: ['tabular-nums'] },
  beside: { maxWidth: '40%' },
  shrinks: { flexShrink: 1 },
})
