// The two doors (ov-1907): where a tab stands, and whether the command ran on
// the runner chosen.

import { beforeEach, describe, expect, it, vi } from 'vitest'

import { clearDoor, isTarget, loadDoor, saveDoor } from '../src/client/doors'
import { grantKeyOf } from '../src/client/runner-dial'

const kept = new Map<string, string>()
beforeEach(() => {
  kept.clear()
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) })
})

describe('the door a tab is at', () => {
  it('survives a reload, and is gone once cleared or unreadable', () => {
    expect(loadDoor()).toBeNull()
    saveDoor({ at: 'let-in', target: { name: 'carson', grantKey: 'k' } })
    expect(loadDoor()).toEqual({ at: 'let-in', target: { name: 'carson', grantKey: 'k' } })
    clearDoor()
    expect(loadDoor()).toBeNull()
    for (const junk of ['nope', '{"at":"elsewhere"}', '{"at":"let-in"}']) {
      kept.set('fc-door', junk)
      expect(loadDoor(), junk).toBeNull()
    }
  })
})

describe('whether the command ran on the runner chosen', () => {
  const ran = { id: 'grant-studio', label: 'studio' }

  it('goes by the grant key, whatever either is called', async () => {
    expect(await isTarget(ran, { name: 'carson', grantKey: await grantKeyOf('grant-studio') })).toBe(true)
    expect(await isTarget(ran, { name: 'studio', grantKey: await grantKeyOf('grant-carson') })).toBe(false)
  })

  it('takes the grant this browser already holds', async () => {
    expect(await isTarget(ran, { name: 'carson', grantId: 'grant-studio' })).toBe(true)
  })

  it('goes by the name only for a runner with no key yet', async () => {
    expect(await isTarget(ran, { name: ' Studio ' })).toBe(true)
    expect(await isTarget(ran, { name: 'carson' })).toBe(false)
  })
})
