/// The conversation holds still while the chat moves and while it is down (ov-2271, slide.tsx). It reads the store through
/// this, which then goes on saying what it said last: the runner's words are in the store as they come, and none is drawn.
/// It catches up in one go: as a finger goes down on the strip, before the chat is told to open, and once it is up.
///
/// One that hasn't been read yet is let through wherever the chat is, so that its first opening finds it made.
///
/// The work under the chat holds still too, but only while the chat moves (ov-2301). Whatever changes there, React Native
/// has every list in the app look through its rows again, on the thread that follows the finger, and lays out and draws
/// again the words that changed: the strip's change with each word the orchestrator writes. `letsWork` has what isn't held.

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

/// `lets` is whether a change is let through while it holds still, by the state it last said and the store's own now.
export function stillWords(glacier: Glacier, lets: (was: State, now: State) => boolean, follows: boolean): StillWords {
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
    stop ??= store.subscribe(() => { if (on || lets(last, store.read())) tell() })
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
  const words = useMemo(() => stillWords(glacier, was => !hasRead(was, now.current), shows), [glacier])
  // Another workspace's is another conversation.
  useLayoutEffect(() => words.catchUp(), [words, workspace])
  return words
}

/// What the work is told of as the chat moves too: what the person did there, and what a list or a page still waits to read, as
/// a ticket opened from the chat does. Held, that page would stand empty until the chat was away.
export const letsWork = (was: State, now: State): boolean =>
  was.ui !== now.ui || [was, now].some(({ topics }) => Object.values(topics).some(({ status }) => status !== 'live' && status !== 'aside'))

/// The work's own, which slide.tsx stops as the chat starts to move and lets go on once it is there.
export function useStillWork(): StillWords {
  const glacier = useGlacier()
  return useMemo(() => stillWords(glacier, letsWork, true), [glacier])
}

/// The work, reading through it. It is still drawn for reasons of its own, as at a turn, with what was there as the move began.
export const StillWork = ({ work, children }: { work: StillWords; children: ReactNode }): ReactNode => <GlacierContext.Provider value={work.glacier}>{children}</GlacierContext.Provider>

/// The conversation as it was last given while it was followed: what is round it is drawn for reasons of its own, as at each turn
/// of the slide, and would draw every line with it.
export function Still({ words, workspace, children }: { words: StillWords; workspace: string; children: ReactNode }): ReactNode {
  const times = useSyncExternalStore(words.subscribe, words.times, words.times)
  const kept = useRef({ words, workspace, times, children })
  const was = kept.current
  if (words.following() || was.words !== words || was.workspace !== workspace || was.times !== times) kept.current = { words, workspace, times, children }
  return <GlacierContext.Provider value={words.glacier}>{kept.current.children}</GlacierContext.Provider>
}
