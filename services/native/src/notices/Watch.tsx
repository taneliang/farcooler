/// What the screens mean for notifications (ov-2075), drawing nothing: news
/// whose screen is on show comes off the lock screen.

import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState } from 'react-native'

import { useSelector, useTopic } from '@farcooler/glacier-core/select/hooks'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import { onArrival, tray } from './native'
import { read, withdraw, type Seen } from './shown'

const onFront = (listener: () => void): (() => void) => {
  const sub = AppState.addEventListener('change', listener)
  return () => sub.remove()
}
const inFront = (): boolean => AppState.currentState === 'active'

export function Watch({ runner, workspace, board, chat }: {
  runner: string
  workspace: string
  /// What is on show: the Board, and the chat.
  board: boolean
  chat: boolean
}): ReactNode {
  const front = useSyncExternalStore(onFront, inFront)
  // Kept read on every screen, as the web's sidebar does, so an item handled anywhere takes its notification down.
  useTopic({ kind: 'needs' })
  const terminal = useSelector(state => orchestratorTerminal(state, workspace))
  const [arrivals, setArrivals] = useState(0)
  useEffect(() => onArrival(() => setArrivals(n => n + 1)), [])
  useEffect(() => {
    if (!front) return
    const seen: Seen[] = [...(board ? [{ runner, board: workspace }] : []), ...(chat && terminal ? [{ runner, terminal }] : [])]
    if (seen.length) void withdraw(tray, notice => seen.some(what => read(notice, what)))
  }, [front, runner, workspace, board, chat, terminal, arrivals])

  return null
}
