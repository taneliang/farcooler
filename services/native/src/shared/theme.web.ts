/// The app's look in its web export, which only the screenshot scripts draw
/// (scripts/shell-shots.mjs): iOS's colors, or Material's with
/// `localStorage['fc.look'] = 'android'`, or a Mac's sizes with `'mac'`, from what they are published to be
/// (system-values.json). A picture of the palette and the layout, not of a
/// phone: the text is the browser's, and there is no glass.
///
/// Metro gives this to its web bundles alone. The web client gets theme.ts.

import { useColorScheme, useWindowDimensions } from 'react-native'

import { IOS, IOS_STATES } from './system-colors'
import values from './system-values.json'
import type { Theme } from './theme'
import { apple, mac } from './theme-apple'
import { isWide, material } from './theme-material'
import { dark, light } from './tokens'

export { space } from './tokens'

const named = <K extends string>(names: Record<K, string>, from: Record<string, string>) =>
  Object.fromEntries(Object.entries<string>(names).map(([part, name]) => [part, from[name]])) as Record<K, string>

function ios(isDark: boolean, onMac: boolean): Theme {
  const system = isDark ? values.ios.dark : values.ios.light
  const ours = isDark ? dark : light
  return {
    ...named(IOS, system), ...named(IOS_STATES, system),
    accent: ours.accent, accentPressed: ours.accentPressed, accentText: ours.accentText, accentSoft: ours.accentSoft, onAccent: ours.onAccent, onWarn: ours.onWarn,
    primary: { fill: ours.accentSoft, words: ours.accentText },
    diffAdd: ours.diffAdd, diffDel: ours.diffDel,
    scrim: isDark ? 'rgba(0, 0, 0, 0.48)' : 'rgba(0, 0, 0, 0.2)', // token-lint: allow the system's own dimming
    ...(onMac ? mac('monospace') : apple(true, 'monospace')),
  }
}

// Kept as made: a screen's styles are cached by the theme (WeakMap), as a phone's are.
const made = new Map<string, Theme>()
export const useTheme = (): Theme => {
  const isDark = useColorScheme() === 'dark'
  const look = typeof localStorage === 'undefined' ? null : localStorage.getItem('fc.look'), android = look === 'android', onMac = look === 'mac'
  const wide = isWide(useWindowDimensions())
  const key = `${look} ${isDark} ${android && wide}`
  if (!made.has(key)) made.set(key, android ? material(isDark ? values.android.dark : values.android.light, isDark, false, wide) : ios(isDark, onMac))
  return made.get(key)!
}
