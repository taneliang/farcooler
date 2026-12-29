/// What the screens mean for notifications (ov-2075), drawing nothing: news
/// whose screen is on show comes off the lock screen, and the item a tap named
/// opens on Needs you once the runner's list has it.

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState } from 'react-native'

import { useGlacier, useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { needOf } from '@farcooler/glacier-core/select/needs'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import { onArrival, tray } from './native'
import { read, withdraw, type Seen } from './shown'

/// Shared.Needs' list.
const LIST = 'needs'
/// How long a tapped item is waited for: a runner somewhere else takes a while to reach.
const WAIT_MS = 60_000

const onFront = (listener: () => void): (() => void) => {
  const sub = AppState.addEventListener('change', listener)
  return () => sub.remove()
}
const inFront = (): boolean => AppState.currentState === 'active'

export function Watch({ runner, workspace, board, pane, wanted, onWanted, onOpen }: {
  runner: string
  workspace: string
  /// What is on show: the Board, and the orchestrator's pane.
  board: boolean
  pane: boolean
  /// The item a tap named, until it has opened or can't.
  wanted: string | null
  onWanted: () => void
  /// Opens it beside its list, where there are two columns.
  onOpen?: (need: string) => void
}): ReactNode {
  const { actions } = useGlacier()
  const front = useSyncExternalStore(onFront, inFront)
  // Kept read on every screen, as the web's sidebar does, so an item handled anywhere takes its notification down.
  useTopic({ kind: 'needs' })
  const terminal = useSelector(state => orchestratorTerminal(state, workspace))
  const [arrivals, setArrivals] = useState(0)
  useEffect(() => onArrival(() => setArrivals(n => n + 1)), [])
  useEffect(() => {
    if (!front) return
    const seen: Seen[] = [...(board ? [{ runner, board: workspace }] : []), ...(pane && terminal ? [{ runner, terminal }] : [])]
    if (seen.length) void withdraw(tray, notice => seen.some(what => read(notice, what)))
  }, [front, runner, workspace, board, pane, terminal, arrivals])

  const here = useSelector(state => wanted !== null && needOf(wanted)(state) !== undefined)
  useEffect(() => {
    if (wanted === null) return
    if (here) {
      if (onOpen) onOpen(wanted)
      else actions.activate(LIST, wanted)
      return onWanted()
    }
    const timer = setTimeout(onWanted, WAIT_MS)
    return () => clearTimeout(timer)
  }, [wanted, here, actions, onWanted, onOpen])
  return null
}
