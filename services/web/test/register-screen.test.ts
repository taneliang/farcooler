// Registering this browser (src/client/register-screen.ts, ov-1616): the page
// shows its words first, and the passkey is asked only from its own button.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { type RegisterPage, registerScreen } from '../src/client/register-screen'
import type { Registered } from '../src/client/sealed'

function page(answers: Registered[]) {
  const shown: { title: string; detail: string; action?: { label: string; run: () => void } }[] = []
  const attempt = vi.fn(async () => answers.shift()!)
  const registered = vi.fn(async () => {})
  const deps: RegisterPage = { status: (title, detail = '', action) => void shown.push({ title, detail, action }), attempt, registered }
  return { deps, shown, attempt, registered, last: () => shown[shown.length - 1] }
}

/// Lets what a press or a load started run on, with no time passing.
const flush = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('registering this browser', () => {
  it('shows its words and asks nothing of the passkey until its button is pressed', async () => {
    const { deps, attempt, last } = page([])
    registerScreen(deps)
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(attempt).not.toHaveBeenCalled()
    expect(last().title).toBe('Add this browser to your account')
    expect(last().detail).toContain('then touch your passkey')
    expect(last().action?.label).toBe('Register This Browser')
  })

  it('asks inside the press, once, and goes on when it is taken', async () => {
    const { deps, attempt, registered, last } = page([{ ok: true }])
    registerScreen(deps)
    last().action!.run()
    // Synchronously: Safari prompts only from the click itself.
    expect(attempt).toHaveBeenCalledOnce()
    expect(last().title).toBe('Adding this browser to your account…')
    expect(last().action).toBeUndefined()
    await flush()
    expect(registered).toHaveBeenCalledOnce()
  })

  it('says why it didn’t, and asks again only from the button', async () => {
    const { deps, attempt, registered, last } = page([{ ok: false, word: 'declined' }, { ok: true }])
    registerScreen(deps)
    last().action!.run()
    await flush()
    expect(last().action?.label).toBe('Register This Browser')
    expect(attempt).toHaveBeenCalledOnce()
    expect(registered).not.toHaveBeenCalled()
    last().action!.run()
    await flush()
    expect(registered).toHaveBeenCalledOnce()
  })
})
