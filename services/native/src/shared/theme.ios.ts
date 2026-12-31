/// The app's look on iPhone and iPad (ov-2089): UIKit's semantic colors, San
/// Francisco's text styles (text.ios.tsx has their Dynamic Type), and iOS's
/// corners. iOS changes every color here by itself with dark mode and Increase
/// Contrast, so there is one theme, and no screen draws again for either.

import { DynamicColorIOS, Platform, PlatformColor } from 'react-native'

import { IOS, IOS_STATES } from './system-colors'
import type { Theme } from './theme'
import { apple, mac } from './theme-apple'
import { dark, light } from './tokens'

export { space } from './tokens'

const named = <K extends string>(names: Record<K, string>) =>
  Object.fromEntries(Object.entries<string>(names).map(([part, name]) => [part, PlatformColor(name)])) as Record<K, ReturnType<typeof PlatformColor>>
/// Ours, with Increase Contrast's in place of it.
const ours = (part: keyof typeof light, strong: keyof typeof light = part) =>
  DynamicColorIOS({ light: light[part], dark: dark[part], highContrastLight: light[strong], highContrastDark: dark[strong] })

const glass = parseInt(String(Platform.Version), 10) >= 26

const theme: Theme = {
  ...named(IOS), ...named(IOS_STATES),
  accent: ours('accent', 'accentPressed'),
  accentPressed: ours('accentPressed'),
  accentText: ours('accentText', 'accentPressed'),
  accentSoft: ours('accentSoft'),
  onAccent: ours('onAccent'),
  onWarn: ours('onWarn'),
  // UIKit's tinted button. A large filled one is for a page with nothing else on it.
  primary: { fill: ours('accentSoft'), words: ours('accentText', 'accentPressed') },
  diffAdd: ours('diffAdd'),
  diffDel: ours('diffDel'),
  // How far iOS dims what is under a sheet. It has no name for it.
  scrim: DynamicColorIOS({ light: 'rgba(0, 0, 0, 0.2)', dark: 'rgba(0, 0, 0, 0.48)' }), // token-lint: allow the system's own dimming
  ...((Platform as { isMacCatalyst?: boolean }).isMacCatalyst ? mac('ui-monospace') : apple(glass, 'ui-monospace')),
}

export const useTheme = (): Theme => theme
