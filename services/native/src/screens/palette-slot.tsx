/// Where the palette is drawn (ov-2262). It is React Native's Modal, which iOS presents from the view controller it is
/// drawn in. The app's root is already presenting while a sheet or a picture is up, and UIKit refuses it a second one:
/// the palette would have the keys and not be seen. So whatever is over the page has a `PaletteSlot` in it, and the
/// palette is drawn in the newest of them, or else where the app draws it (`PaletteHere`).

import { useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react'

let drawn: ReactNode = null
/// What is over the page, the newest last.
const slots: object[] = []
const hearers = new Set<() => void>()
const tell = (): void => { for (const hearer of [...hearers]) hearer() }

export const paletteSlots = {
  subscribe(hearer: () => void): () => void { hearers.add(hearer); return () => { hearers.delete(hearer) } },
  /// What `slot` draws; null is the app's own place, which draws it while nothing is over the page.
  read: (slot: object | null): ReactNode => (slots.at(-1) ?? null) === slot ? drawn : null,
  add(slot: object): () => void {
    slots.push(slot)
    tell()
    return () => { slots.splice(slots.indexOf(slot), 1); tell() }
  },
  draw(palette: ReactNode): void {
    drawn = palette
    tell()
  },
}

function useDrawn(slot: object | null): ReactNode {
  const read = (): ReactNode => paletteSlots.read(slot)
  return useSyncExternalStore(paletteSlots.subscribe, read, read)
}

/// In a sheet or a Modal, while it is up.
export function PaletteSlot(): ReactNode {
  const [slot] = useState<object>(() => ({}))
  useLayoutEffect(() => paletteSlots.add(slot), [slot])
  return useDrawn(slot)
}

/// The app's own place for the palette, and what says what it is now.
export function PaletteHere({ palette }: { palette: ReactNode }): ReactNode {
  useLayoutEffect(() => { paletteSlots.draw(palette) })
  useLayoutEffect(() => () => paletteSlots.draw(null), [])
  return useDrawn(null)
}
