import { describe, expect, it, vi } from 'vitest'

import { INITIAL, ShellStore } from '../src/client/shell/store'

// The shell's view model (ov-1510): app.ts and work-screen.ts write it, React
// renders it, so a write that changes nothing must render nothing.

describe('the shell store', () => {
  it('tells its listeners about a change, and not about a write that changes nothing', () => {
    const store = new ShellStore()
    const heard = vi.fn()
    store.subscribe(heard)
    store.set({ page: 'plan' })
    expect(store.read().page).toBe('plan')
    expect(heard).toHaveBeenCalledTimes(1)
    store.set({ page: 'plan', spaces: [] })
    store.set({ runner: { ...INITIAL.runner } })
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('stops telling a listener once it unsubscribes', () => {
    const store = new ShellStore()
    const heard = vi.fn()
    store.subscribe(heard)()
    store.set({ lost: 1 })
    expect(heard).not.toHaveBeenCalled()
  })

  it('resets a workspace’s state and handlers, keeping the screen, the runner and whether it is this computer’s', () => {
    const store = new ShellStore()
    const pickSpace = vi.fn()
    store.handle({ pickSpace })
    store.set({ screen: 'work', runner: { id: 'studio', label: 'studio', health: 'Connected', runtime: '' }, linkLost: true, local: true, page: 'board', startWork: 'Start Work', lost: 1 })
    store.reset()
    const state = store.read()
    expect(state).toEqual({ ...INITIAL, screen: 'work', runner: { id: 'studio', label: 'studio', health: 'Connected', runtime: '' }, linkLost: true, local: true })
    store.handlers.pickSpace('w')
    expect(pickSpace).not.toHaveBeenCalled()
  })
})
