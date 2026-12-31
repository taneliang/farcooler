/// The conversation holds still while the chat moves and while it is down (ov-2271, slide.tsx). It reads the store through
/// this, which then goes on saying what it said last: the runner's words are in the store as they come, and none is drawn.
/// It catches up in one go: as a finger goes down on the strip, before the chat is told to open, and once it is up.
///
/// One that hasn't been read yet is let through wherever the chat is, so that its first opening finds it made.

import { useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react'

import { GlacierContext, useGlacier, type Glacier } from '@farcooler/glacier-core/select/hooks'
import { orchestratorTerminal } from '@farcooler/glacier-core/select/thread'
import type { State } from '@farcooler/glacier-core/store/store'

export interface StillWords {
  /// What the conversation reads and calls.
  readonly glacier: Glacier
  /// Whether it is told of each change.
  follow(on: boolean): void
  /// It is told of what has changed, once.
  catchUp(): void
  readonly following: () => boolean
  /// How often it caught up, which `subscribe` says too.
  readonly times: () => number
  subscribe(listener: () => void): () => void
}

/// `read` is whether the conversation has been read, by a state of the store.
export function stillWords(glacier: Glacier, read: (state: State) => boolean, follows: boolean): StillWords {
  const { store } = glacier
  let on = follows, last = store.read(), times = 0
  const listeners = new Set<() => void>()
  let stop: (() => void) | null = null
  const tell = (): void => {
    last = store.read()
    for (const listener of [...listeners]) listener()
  }
  const catchUp = (): void => {
    times++
    tell()
  }
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener)
    stop ??= store.subscribe(() => { if (on || !read(last)) tell() })
    return () => {
      listeners.delete(listener)
      if (listeners.size) return
      stop?.()
      stop = null
    }
  }
  const own: Partial<typeof store> = { read: () => on ? store.read() : last, subscribe }
  return {
    // Only these two are its own: what is written goes where it did.
    glacier: { ...glacier, store: new Proxy(store, { get(of, name) {
      const value = Reflect.get(own, name) ?? Reflect.get(of, name)
      return typeof value === 'function' && !(name in own) ? value.bind(of) : value
    } }) },
    follow(now) {
      if (now === on) return
      if (!now) last = store.read()
      on = now
      if (now) catchUp()
    },
    catchUp, subscribe, following: () => on, times: () => times,
  }
}

const hasRead = (state: State, workspace: string): boolean => {
  const terminal = orchestratorTerminal(state, workspace)
  return state.topics[terminal === null ? `agents:${workspace}` : `thread:${terminal}`]?.status === 'live'
}

export function useStillWords(workspace: string, shows: boolean): StillWords {
  const glacier = useGlacier()
  const now = useRef(workspace)
  now.current = workspace
  // eslint-disable-next-line react-hooks/exhaustive-deps -- how it starts: the slide says the rest
  const words = useMemo(() => stillWords(glacier, state => hasRead(state, now.current), shows), [glacier])
  // Another workspace's is another conversation.
  useLayoutEffect(() => words.catchUp(), [words, workspace])
  return words
}

/// The conversation as it was last given while it was followed: what is round it is drawn for reasons of its own, as at each turn
/// of the slide, and would draw every line with it.
export function Still({ words, workspace, children }: { words: StillWords; workspace: string; children: ReactNode }): ReactNode {
  const times = useSyncExternalStore(words.subscribe, words.times, words.times)
  const kept = useRef({ words, workspace, times, children })
  const was = kept.current
  if (words.following() || was.words !== words || was.workspace !== workspace || was.times !== times) kept.current = { words, workspace, times, children }
  return <GlacierContext.Provider value={words.glacier}>{kept.current.children}</GlacierContext.Provider>
}
