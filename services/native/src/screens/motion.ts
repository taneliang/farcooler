/// Motion (ov-2095). A page, a sheet and a tab come and go as the system has
/// them. With Reduce Motion on (Android: Remove animations) nothing moves:
/// a page or a sheet fades in on iOS, as its own Prefer Cross-Fade Transitions
/// has it, and is simply there on Android, where the person asked for no
/// animation at all. A swipe back still follows the finger.
///
/// The message box moves as the systems' own do: it grows, and Send comes, unless Reduce Motion is on (message-field.tsx,
/// ov-2236). The app moves nothing else: its lists jump to a place (kept-list.tsx), and
/// a spinner is the system's own, which goes on turning as in every other app.

import type { NativeStackNavigationOptions } from '@react-navigation/native-stack'
import { useEffect, useState } from 'react'
import { AccessibilityInfo } from 'react-native'

/// Whether the person has asked for less motion, as that changes.
export function useStill(): boolean {
  const [still, setStill] = useState(false)
  useEffect(() => {
    let heard = false
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', on => { heard = true; setStill(on) })
    // An answer that comes after a change is the older of the two.
    void AccessibilityInfo.isReduceMotionEnabled().then(on => { if (!heard) setStill(on) }, () => {})
    return () => { heard = true; sub.remove() }
  }, [])
  return still
}

/// How a page or a sheet comes and goes. Nothing is said while the system decides.
export const stackMotion = (still: boolean, os: string): Pick<NativeStackNavigationOptions, 'animation'> =>
  !still ? {} : { animation: os === 'ios' ? 'fade' : 'none' }
/// And a tab.
export const tabMotion = (still: boolean): { animation?: 'none' } => still ? { animation: 'none' } : {}
