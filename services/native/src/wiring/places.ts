/// Where each workspace was left, around a launch (ov-2246, places/keep.ts): read as the app starts, and written down a moment
/// after anything moves, and as the app leaves the front.

import { useEffect, useRef } from 'react'
import { AppState } from 'react-native'

import type { Nav } from '@farcooler/glacier-core/select/navigation'
import { NO_PLACES, type Places } from '../places/keep'
import { places } from '../places/native'

/// A place that can't be read, as on a locked phone, costs the app its start and no more.
export const placesOf = (runner: string): Places => { try { return places.of(runner) } catch { return NO_PLACES } }

/// How often the model is looked at: a list says how far it is scrolled without a word to anyone else (place.ts's `spot`).
const LOOK_MS = 2000

export function useKeepPlaces(runner: string | null, read: () => Nav, nav: Nav, pins: readonly string[], tabs: Places['tabs']): void {
  const now = useRef({ pins, tabs })
  now.current = { pins, tabs }
  const write = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (runner === null) return
    const keep = places.keeps(runner)
    let was: { nav: Nav; pins: unknown; tabs: unknown } | null = null
    const look = (): void => {
      const nav = read(), { pins, tabs } = now.current
      if (was?.nav === nav && was.pins === pins && was.tabs === tabs) return
      was = { nav, pins, tabs }
      keep({ full: nav.full, spaces: nav.spaces, pins, tabs })
    }
    write.current = look
    const timer = setInterval(look, LOOK_MS), sub = AppState.addEventListener('change', state => { if (state !== 'active') look() })
    return () => { clearInterval(timer); sub.remove(); look(); write.current = null }
  }, [runner, read])
  // A pin, and a move of the app's, are written soon: a person who does one may close the app next.
  useEffect(() => {
    const soon = setTimeout(() => write.current?.(), 300)
    return () => clearTimeout(soon)
  }, [nav, pins, tabs])
}
