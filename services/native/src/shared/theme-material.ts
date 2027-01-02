/// Material 3's look, from a palette of its roles: Android's (theme.android.ts)
/// and the web export's stand-in for it (theme.web.ts). No React Native here.

import { ANDROID, moreContrast, type Neutral } from './system-colors'
import type { Theme } from './theme'
import { dark, light, space } from './tokens'

/// The roles this app draws with, each a `#RRGGBBAA`.
export type Palette = Readonly<Record<(typeof ANDROID)[Neutral] | 'scrim', string>>

/// Material's margins are wider from here: a tablet, by the window's shorter side.
const TABLET = 600
export const isWide = ({ width, height }: { width: number; height: number }): boolean => Math.min(width, height) >= TABLET

/// `strong` is a person's ask for more contrast by another setting than the palette's own. `wide` is a tablet.
export function material(colors: Palette, isDark: boolean, strong: boolean, wide: boolean): Theme {
  const ours = isDark ? dark : light
  const more = strong || moreContrast(colors, isDark)
  const neutrals = Object.fromEntries(Object.entries(ANDROID).map(([part, role]) => [part, colors[role]])) as Record<Neutral, string>
  return {
    ...neutrals,
    accent: more ? ours.accentPressed : ours.accent,
    accentPressed: ours.accentPressed,
    accentText: more ? ours.accentPressed : ours.accentText,
    accentSoft: ours.accentSoft,
    onAccent: ours.onAccent,
    onWarn: ours.onWarn,
    warn: ours.amber,
    ok: ours.green,
    okText: ours.greenText,
    diffAdd: ours.diffAdd,
    diffDel: ours.diffDel,
    // Material's scrim is drawn at 32%.
    scrim: `${colors.scrim.slice(0, 7)}52`,
    type: {
      title: { fontSize: 22, lineHeight: 28, fontWeight: '400' },
      bar: { fontSize: 22, lineHeight: 28, fontWeight: '400' },
      heading: { fontSize: 16, lineHeight: 24, fontWeight: '500' },
      body: { fontSize: 16, lineHeight: 24 },
      detail: { fontSize: 14, lineHeight: 20 },
      meta: { fontSize: 12, lineHeight: 16 },
      group: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
      small: { fontSize: 12, lineHeight: 16, fontWeight: '500' },
      button: { fontSize: 14, lineHeight: 20, fontWeight: '500' },
      mono: { fontSize: 13, lineHeight: 18, fontFamily: 'monospace' },
      monoSmall: { fontSize: 12, lineHeight: 16, fontFamily: 'monospace' },
    },
    radius: { control: 24, group: 12, sheet: 28, field: 4, box: 24, bubble: 20, code: 8 },
    list: { row: 56, corner: 4, gap: 2, line: false, table: 48 },
    primary: { fill: more ? ours.accentPressed : ours.accent, words: ours.onAccent },
    // Material's small button, as tall as a touch.
    answer: { height: 48, radius: 24, type: { fontSize: 14, lineHeight: 20, fontWeight: '500' } },
    message: { sendInside: false, send: 48, tail: 4 },
    // Its pressed state layer: 10% of the words' color.
    ripple: `${colors.onSurface.slice(0, 7)}1A`,
    touch: 48,
    edge: wide ? space['6'] : space['4'],
  }
}
