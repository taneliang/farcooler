/// The app's look on Android (ov-2089): Material 3's palette, which is the
/// wallpaper's from Android 12 and the baseline before, with its type scale and
/// shapes (theme-material.ts).
///
/// The palette is asked for once and kept, not once a row: it is asked for
/// again when the scheme or the window changes, when the person turns on high
/// contrast text, and when the app comes back, as the wallpaper and the
/// contrast setting are changed outside it. A theme that comes out the same is
/// the same object, so nothing draws again.

import { useSyncExternalStore } from 'react'
import { AccessibilityInfo, Appearance, AppState, Dimensions } from 'react-native'
import { getMaterialColors } from '@expo/ui/jetpack-compose'

import type { Theme } from './theme'
import { material } from './theme-material'

export { space } from './tokens'

/// Material's margins are wider from here.
const TABLET = 600

let highText = false
let said = ''
let now: Theme
const listeners = new Set<() => void>()

function read(): void {
  const dark = Appearance.getColorScheme() === 'dark'
  const colors = getMaterialColors({ scheme: dark ? 'dark' : 'light' })
  const { width, height } = Dimensions.get('window')
  const wide = Math.min(width, height) >= TABLET
  const saying = JSON.stringify([colors, dark, highText, wide])
  if (saying === said) return
  said = saying
  now = material(colors, dark, highText, wide)
  for (const listener of listeners) listener()
}
read()
Appearance.addChangeListener(read)
Dimensions.addEventListener('change', read)
AppState.addEventListener('change', state => { if (state === 'active') read() })
const highTextIs = (on: boolean): void => { highText = on; read() }
AccessibilityInfo.addEventListener('highTextContrastChanged', highTextIs)
void AccessibilityInfo.isHighTextContrastEnabled().then(highTextIs, () => {})

const listen = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useTheme = (): Theme => useSyncExternalStore(listen, () => now)
