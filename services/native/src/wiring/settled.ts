/// What the system's bars were told, or said, while the window or the tabs were changing is not to be believed (ov-2234).
/// From real iPhone Duo pictures: a room measured on the way was kept, with the message box 200 points over the tabs and
/// the conversation's title under the clock, and Needs you's badge stayed at the index it had before a tab was added.

import { useEffect, useState } from 'react'

/// How long after the last change the system has drawn it: its own turn, then what React Native says of it.
export const SETTLE = 700

/// Says which pass this is for `key`, the window's size or the tabs there are: `turning` at once when it changes, and
/// `still` once it has stayed so. What measures is made anew with each, so the last word is of a window at rest.
export function useSettled(key: string): { still: boolean; pass: string } {
  const [at, setAt] = useState(key)
  useEffect(() => {
    if (at === key) return
    const later = setTimeout(() => setAt(key), SETTLE)
    return () => clearTimeout(later)
  }, [at, key])
  const still = at === key
  return { still, pass: `${key} ${still ? 'still' : 'turning'}` }
}

/// The last pass that this page was in front for: iOS lays out no tab behind it, so what is made anew there would be made
/// at the size the window had.
export function useFrontPass(key: string, front: boolean): string {
  const { pass } = useSettled(key)
  const [seen, setSeen] = useState(pass)
  if (front && seen !== pass) setSeen(pass)
  return front ? pass : seen
}
