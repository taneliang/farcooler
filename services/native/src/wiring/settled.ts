/// What the system's bars were told, or said, while the window or the tabs were changing is not to be believed (ov-2234).
/// From real iPhone Duo pictures: a room measured on the way was kept, with the message box 200 points over the tabs and
/// the conversation's title under the clock.

import { useEffect, useState } from 'react'

/// How long after the last change the system has drawn it: its own turn, then what React Native says of it.
export const SETTLE = 700

/// Says which pass this is for `key`, the window's size or the tabs there are: `turning` at once when it changes, and
/// `still` once SETTLE has gone by with no other change. A size that goes back to what it was within that is two changes,
/// not none: what measured on the way has to measure again. What measures is made anew with each pass, so the last word
/// is of a window at rest.
export function useSettled(key: string): { pass: string } {
  const [last, setLast] = useState({ key, changes: 0 })
  const changes = last.key === key ? last.changes : last.changes + 1
  if (last.key !== key) setLast({ key, changes })
  const [at, setAt] = useState(0)
  useEffect(() => {
    if (at === changes) return
    const later = setTimeout(() => setAt(changes), SETTLE)
    return () => clearTimeout(later)
  }, [at, changes])
  const still = at === changes
  return { pass: `${changes} ${still ? 'still' : 'turning'}` }
}
