/// Which of the system's own colors draws each neutral part of the app
/// (ov-2089; the table is reports/ov-2088's): UIKit's semantic colors by name,
/// and Material's color roles. Names only, so the Node tests read them too:
/// test/system-look.test.mjs holds our accent to every ground here.

/// The neutral parts, and the states whose color a system has.
export type Neutral =
  /// The page's ground, a sheet's or dialog's, and a card's or group's on either.
  | 'bgPanel' | 'bgRaised' | 'bgCard'
  /// A field's and a segmented control's track; and an answer's that isn't the filled one.
  | 'fill' | 'button'
  /// The chosen segment on its track, a chosen or opened row, and one under a finger.
  | 'segment' | 'bgSelected' | 'bgPressed'
  /// A line between things, a stronger one, and a control's edge.
  | 'border' | 'borderStrong' | 'controlEdge'
  /// Words: said first, said quietly, quieter still, and a field's before anything is typed.
  | 'text' | 'textMuted' | 'textFaint' | 'placeholder'
  /// Failed, and words that say so or end something.
  | 'danger' | 'dangerText'

/// `PlatformColor` names. Each follows dark mode and Increase Contrast by itself.
export const IOS = {
  bgPanel: 'systemGroupedBackground', bgRaised: 'secondarySystemBackground', bgCard: 'secondarySystemGroupedBackground',
  fill: 'tertiarySystemFill', button: 'tertiarySystemFill',
  segment: 'tertiarySystemBackground', bgSelected: 'secondarySystemFill', bgPressed: 'systemFill',
  border: 'separator', borderStrong: 'opaqueSeparator', controlEdge: 'systemGray',
  // Never tertiaryLabel for words to read: it is under 2:1. The two quiet ones differ by size alone here.
  text: 'label', textMuted: 'secondaryLabel', textFaint: 'secondaryLabel', placeholder: 'placeholderText',
  danger: 'systemRed', dangerText: 'systemRed',
} as const satisfies Record<Neutral, string>
/// On iOS the system has these two hues as well: Material has no role for either, so Android's are ours.
export const IOS_STATES = { warn: 'systemOrange', ok: 'systemGreen', okText: 'systemGreen' } as const

/// Material 3's roles, as `getMaterialColors` names them.
export const ANDROID = {
  bgPanel: 'surface', bgRaised: 'surfaceContainerHigh', bgCard: 'surfaceContainer',
  // Material's tonal button.
  fill: 'surfaceContainerHighest', button: 'secondaryContainer',
  // One under `fill`: an opened row has buttons on it.
  segment: 'secondaryContainer', bgSelected: 'surfaceContainerHigh', bgPressed: 'surfaceContainerHighest',
  border: 'outlineVariant', borderStrong: 'outline', controlEdge: 'outline',
  text: 'onSurface', textMuted: 'onSurfaceVariant', textFaint: 'onSurfaceVariant', placeholder: 'onSurfaceVariant',
  danger: 'error', dangerText: 'error',
} as const satisfies Record<Neutral, string>

/// The parts our accent is drawn on, as words, a filled button or a mark. Not a chosen segment: its words are `text`.
export const GROUNDS = ['bgPanel', 'bgRaised', 'bgCard', 'fill', 'bgSelected', 'bgPressed'] as const satisfies readonly Neutral[]

/// WCAG's contrast between two opaque `#RRGGBB` colors (a `#RRGGBBAA`'s alpha is not read).
export function contrast(a: string, b: string): number {
  const light = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5].map(at => {
      const c = parseInt(hex.slice(at, at + 2), 16) / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [x, y] = [light(a), light(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/// Whether Android's "Color contrast" setting is above its standard step. Material's palette follows it, and nothing
/// says so outright: the quiet words are about 9:1 on the ground in light and 11:1 in dark at the standard step, on any
/// wallpaper, and at least 11 and 13 at the next.
export const moreContrast = (colors: { surface: string; onSurfaceVariant: string }, dark: boolean): boolean =>
  contrast(colors.onSurfaceVariant, colors.surface) > (dark ? 12.2 : 10.2)
