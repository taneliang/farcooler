/// A notification tapped opens what it names, on its own runner (ov-2075).

import { useCallback, useEffect, useRef, useState } from 'react'

import { phoneNow } from '../account/native'
import { keepTold, onTap } from '../notices/native'
import type { Goes } from '../notices/shown'
import type { RunnerSource } from '../runner/source'

/// Where the last notification tapped goes, until the app is there. `current` is the account's runner in use.
export function useTapped(current: string | null, pick: (id: string) => void) {
  const [tapped, setTapped] = useState<Goes | null>(null)
  const inUse = useRef<string | null>(null)
  inUse.current = current
  useEffect(() => keepTold(), [])
  useEffect(() => onTap(({ runner, goes }) => {
    if (runner !== null) {
      // Only a runner this phone holds a pin for: the data came through the relay and Apple.
      if (!phoneNow()?.runner(runner)) return
      if (runner !== inUse.current) pick(runner)
    }
    setTapped(goes)
  }), [pick])
  const arrived = useCallback(() => setTapped(null), [])
  return { tapped, arrived }
}

/// A notification tapped: its screen, and the item on it once the runner's list has it (notices/Watch.tsx).
export function useWanted({ tapped, arrived }: ReturnType<typeof useTapped>, source: RunnerSource | null, go: (id: string) => void, setBoardTab: (tab: string | null) => void) {
  const [ready, setReady] = useState(false)
  const [wanted, setWanted] = useState<string | null>(null)
  const found = useCallback(() => setWanted(null), [])
  useEffect(() => {
    if (!tapped || !ready) return
    arrived()
    // Said to the source before it has connected, when the tap opened the app: it shows it once the runner names it.
    if (tapped.workspace) source?.show(tapped.workspace)
    if (tapped.to === 'Board') setBoardTab(null)
    setWanted(tapped.to === 'Needs' ? tapped.need : null)
    go(tapped.to)
  }, [tapped, ready, source])
  return { wanted, found, setReady }
}
