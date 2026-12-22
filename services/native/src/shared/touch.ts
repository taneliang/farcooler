/// Whether a finger drives the window: always in the app, and on the web when
/// the main pointer is one. No React Native here: the web's lists read it too.

import { useSyncExternalStore } from 'react'

const COARSE = '(pointer: coarse)'
const onPointer = (changed: () => void): (() => void) => {
  const query = matchMedia(COARSE)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}
const always = (): (() => void) => () => {}
const known = typeof matchMedia === 'function'

export const useTouch = (): boolean => useSyncExternalStore(known ? onPointer : always, () => !known || matchMedia(COARSE).matches)
