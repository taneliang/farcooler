/// Segments drawn by hand: what ov-2088 names where the system's fail. The system's are all of one width and cut a name
/// that doesn't fit; these are each as wide as their words.

import { useState, type ReactNode } from 'react'
import { Pressable, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent } from 'react-native'

import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'

export interface SegmentsProps {
  /// The group's name to VoiceOver and TalkBack.
  label: string
  /// Its name to a test, before each one's own.
  id: string
  items: readonly { id: string; label: string; count?: number }[]
  value: string
  onChange(id: string): void
}

/// What a segment says, its count after its name.
export const wordsOf = ({ label, count }: SegmentsProps['items'][number]): string => (count ? `${label} ${count}` : label)

/// Whether the longest name fits a segment: `each` is how wide a letter is at this size, by the most, and `round` what
/// the system keeps beside the words. A bit over is safe: these stand in.
export const fits = (items: SegmentsProps['items'], width: number, { each, round }: { each: number; round: number }): boolean =>
  Math.max(...items.map(item => wordsOf(item).length)) * each + round <= width / items.length

/// Whether the system's segments fit where they are, and what tells how wide that is. Until it is known they are taken to.
export function useFit(items: SegmentsProps['items'], letter: { each: number; round: number }, grows: boolean): [boolean, (event: LayoutChangeEvent) => void] {
  const [width, setWidth] = useState<number | null>(null)
  const { fontScale } = useWindowDimensions()
  return [width === null || fits(items, width, { ...letter, each: letter.each * (grows ? fontScale : 1) }), event => setWidth(event.nativeEvent.layout.width)]
}

export function DrawnSegments({ label, id, items, value, onChange }: SegmentsProps): ReactNode {
  const t = useTheme()
  const radius = { borderRadius: t.radius.control }
  return (
    <View style={[styles.row, radius, { backgroundColor: t.fill }]} accessibilityRole="tablist" accessibilityLabel={label}>
      {items.map(item => {
        const on = item.id === value
        return (
          <Pressable key={item.id} testID={`${id}-${item.id}`} onPress={() => onChange(item.id)} accessibilityRole="tab" aria-selected={on}
            style={({ pressed }) => [styles.one, radius, (on || pressed) && { backgroundColor: on ? t.segment : t.bgPressed }]}>
            {/* The same weight on and off, so they hold still as one is picked. */}
            <Text style={[t.type.detail, { color: on ? t.text : t.textMuted }]} numberOfLines={1} maxFontSizeMultiplier={1.3}>
              {item.label}{item.count ? <Text style={[styles.count, { color: t.textFaint }]}> {item.count}</Text> : null}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', padding: space['0'] },
  // As wide as its words need, so four fit a page beside the docked orchestrator.
  one: { flexGrow: 1, minHeight: 44, paddingHorizontal: space['1'], alignItems: 'center', justifyContent: 'center' },
  count: { fontWeight: '400', fontVariant: ['tabular-nums'] },
})
