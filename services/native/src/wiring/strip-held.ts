/// The strip under the finger as its long press opened the menu (ov-2246), and where the menu goes by it. A tab has a strip
/// of its own, so the one that was held says which; where it is, the menu asks it as it opens and as the window turns.
///
/// Only type imports: the Node tests load this file as it is.

import type { ComponentRef } from 'react'
import type { View } from 'react-native'

export interface Box { x: number; y: number; width: number; height: number }

export const stripHeld: { view: ComponentRef<typeof View> | null; /** It is our card, whole; in iOS's accessory it is the line alone. */ card: boolean; /** Where the finger was, in the window. TalkBack and VoiceOver have none. */ finger: { x: number; y: number } | null } = { view: null, card: false, finger: null }

/// The menu is over the strip, from its start, and `gap` from it; over our card it is no wider than that, so that it keeps to
/// the list's column. `strip` is null where nothing can say where that is.
/// iOS lays its accessory out by itself, so a place that the finger wasn't in isn't the strip's, and the finger's is taken.
export function menuAt({ strip, card, finger, width, height, insets, edge, gap, touch, most }: {
  strip: Box | null; card: boolean; finger: { x: number; y: number } | null; width: number; height: number; insets: { top: number; right: number; bottom: number; left: number }; edge: number; gap: number; touch: number; most: number
}): { left: number; bottom: number; width: number } {
  const start = insets.left + edge, end = width - insets.right - edge
  const there = strip !== null && strip.width > 0 && strip.y > 0 && strip.y < height && (!finger || (finger.y >= strip.y && finger.y <= strip.y + strip.height))
  const top = there ? strip.y : finger ? finger.y - touch / 2 : height - insets.bottom - 2 * touch
  const left = there ? Math.max(insets.left, Math.min(strip.x, end - touch)) : start
  return { left, bottom: height - top + gap, width: Math.min(most, end - left, there && card ? strip.width : Infinity) }
}
