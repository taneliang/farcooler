/// The workspaces as the app lists them (ov-2246): the rows of Workspaces, which ones are pinned, and what each is called
/// wherever it is named. Their order is the swipe's and the keys' too.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { AppState } from 'react-native'

import { chatRows, sameRows, unreadAt, type ChatRow } from '@farcooler/glacier-core/select/chats'
import type { State } from '@farcooler/glacier-core/store/store'
import type { nativeGlacier } from '../glacier'
import type { Space } from '../runner/link'
import type { RunnerSource } from '../runner/source'

const noStatus = (): (() => void) => () => {}
const NONE: readonly Space[] = []

export interface Spaces {
  readonly rows: readonly ChatRow[]
  /// The runner has said in this run which there are: until then they are as the device kept them, if at all.
  readonly told: boolean
  pin(id: string): void
  /// The person has read its words, as its row has them.
  read(id: string): void
}

const chatsRead = ({ topics }: State): boolean => topics.chats?.status === 'live'

/// Each reads the store from outside the tree that gives it, as the rest of the app's wiring does.
function useStore<T>({ store }: ReturnType<typeof nativeGlacier>, select: (state: State) => T, equal: (a: T, b: T) => boolean): T {
  const read = useMemo(() => {
    let was: { value: T } | null = null
    return (): T => {
      const value = select(store.read())
      if (!was || !equal(was.value, value)) was = { value }
      return was.value
    }
  }, [store, select, equal])
  return useSyncExternalStore(store.subscribe, read, read)
}

export function useSpaces(source: RunnerSource | null, glacier: ReturnType<typeof nativeGlacier>, pins: readonly string[], setPins: (change: (was: readonly string[]) => readonly string[]) => void): Spaces {
  useEffect(() => glacier.sync.want({ kind: 'chats' }), [glacier])
  const named = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.workspaces ?? NONE)
  const rows = useStore(glacier, useCallback(state => chatRows(state, named, pins), [named, pins]), sameRows)
  const live = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status.state === 'live')
  const heard = useStore(glacier, chatsRead, Object.is)
  // A runner with no rows names them as it is dialed. Beside rows that the device kept, those names have to be among them.
  const told = heard || (live && named.length > 0 && named.every(({ id }) => rows.some(row => row.id === id)))
  const pin = useCallback((id: string) => setPins(was => was.includes(id) ? was.filter(each => each !== id) : [...was, id]), [setPins])
  const read = useCallback((id: string) => {
    const at = unreadAt(id)(glacier.store.read())
    if (at !== null) glacier.actions.chatRead(id, at)
  }, [glacier])
  return useMemo(() => ({ rows, told, pin, read }), [rows, told, pin, read])
}

/// The chat on show, with the app in front, is read: on every device its row says so, and its words as they come.
export function useChatRead(glacier: ReturnType<typeof nativeGlacier>, workspace: string, shows: boolean): void {
  useEffect(() => {
    if (!shows) return
    let said = ''
    const look = (): void => {
      const state = glacier.store.read(), { status, cursor } = state.topics.chats ?? {}
      const at = AppState.currentState === 'active' && status === 'live' ? unreadAt(workspace)(state) : null
      // Once for each thing the runner says of the chats: a mark that didn't arrive goes again with the next.
      if (at === null || said === `${at} ${cursor}`) return
      said = `${at} ${cursor}`
      glacier.actions.chatRead(workspace, at)
    }
    look()
    const unread = glacier.store.subscribe(look), front = AppState.addEventListener('change', look)
    return () => { unread(); front.remove() }
  }, [glacier, workspace, shows])
}
