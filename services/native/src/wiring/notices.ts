/// A notification tapped opens what it names, on its own runner (ov-2075).

import { useCallback, useEffect, useRef, useState } from 'react'

import { phoneNow } from '../account/native'
import { keepTold, onTap } from '../notices/native'
import type { Goes, NewKey } from '../notices/shown'
import type { usePlace } from './place'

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

/// A notification tapped: what it names, once the app is there. A new key is kept here and not in the route, which a link
/// from another app could fill in.
export function useWanted({ tapped, arrived }: ReturnType<typeof useTapped>, { ready, go }: Pick<ReturnType<typeof usePlace>, 'ready' | 'go'>, firstTab: (workspace: string | null) => void) {
  const [newKey, setNewKey] = useState<NewKey | null>(null)
  const onKeySeen = useCallback(() => setNewKey(null), [])
  useEffect(() => {
    if (!tapped || !ready) return
    arrived()
    const { link, key } = tapped
    if (link.thing.kind === 'list' && link.thing.place === 'board') firstTab(link.workspace)
    if (key) setNewKey(key)
    go(link)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tapped, ready])
  return { newKey, onKeySeen }
}
