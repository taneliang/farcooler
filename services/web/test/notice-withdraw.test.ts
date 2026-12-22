// A notification already handled in the app comes off the lock screen (ov-1926).

import { describe, expect, it } from 'vitest'

import { onShow, withdrawHandled, type Seen } from '../src/client/notice-withdraw'

function shown(items: unknown) {
  const n = { data: { open: '/?view=needs', items }, closed: false, close() { n.closed = true } }
  return n
}

describe('withdrawing handled notifications', () => {
  it('closes one whose every item left a list just read, and no other', async () => {
    const gone = shown([{ runner: 'run-1', id: 'decision:a' }, { runner: 'run-1', id: 'review:b' }])
    const half = shown([{ runner: 'run-1', id: 'decision:a' }, { runner: 'run-1', id: 'review:c' }])
    const elsewhere = shown([{ runner: 'run-2', id: 'decision:a' }])
    const finished = shown([])
    const plain = { data: { open: '/' }, closed: false, close() { plain.closed = true } }
    const registration = Promise.resolve({ getNotifications: async () => [gone, half, elsewhere, finished, plain] })
    expect(await withdrawHandled([{ runner: 'run-1', ids: ['review:c'] }], registration)).toBe(1)
    expect([gone, half, elsewhere, finished, plain].map(n => n.closed)).toEqual([true, false, false, false, false])
  })

  it('is quiet where the browser has no worker or no notifications', async () => {
    expect(await withdrawHandled([{ runner: 'run-1', ids: [] }], Promise.resolve(undefined))).toBe(0)
    expect(await withdrawHandled([{ runner: 'run-1', ids: [] }], Promise.reject(new Error('no')))).toBe(0)
    expect(await withdrawHandled([], Promise.resolve({ getNotifications: async () => [shown([{ runner: 'r', id: 'x' }])] }))).toBe(0)
  })
})

describe('withdrawing news once it is seen', () => {
  const note = (data: unknown) => {
    const n = { data, closed: false, close() { n.closed = true } }
    return n
  }
  const all = () => {
    const l = (ticket: string, workspace = 'w-1', runner = 'run-1') => ({ runner, workspace, ticket })
    const ns = {
      one: note({ landed: [l('a')] }), two: note({ landed: [l('a'), l('b')] }), other: note({ landed: [l('a'), l('c', 'w-2')] }), theirs: note({ landed: [l('a', 'w-1', 'run-2')] }),
      red: note({ red: { runner: 'run-1', workspace: 'w-1' } }), needs: note({ items: [{ runner: 'run-1', id: 'review:b' }] }),
    }
    const registration = Promise.resolve({ getNotifications: async () => Object.values(ns) })
    return { registration, closed: () => Object.entries(ns).filter(([, n]) => n.closed).map(([name]) => name) }
  }

  const front = Object.assign(new EventTarget(), { visibilityState: 'visible' }) as never
  const see = async (what: Seen, registration: ReturnType<typeof all>['registration']) => {
    onShow(what, front, () => registration)
    await new Promise(done => setTimeout(done))
  }

  it('takes a landing down when its ticket or its Landings is on show, and main red with the Landings', async () => {
    const ticket = all()
    await see({ runner: 'run-1', ticket: 'a' }, ticket.registration)
    expect(ticket.closed()).toEqual(['one'])
    const landings = all()
    await see({ runner: 'run-1', workspace: 'w-1' }, landings.registration)
    expect(landings.closed()).toEqual(['one', 'two', 'red'])
    // Reading Needs You says nothing of either.
    const needs = all()
    await withdrawHandled([{ runner: 'run-1', ids: [] }], needs.registration)
    expect(needs.closed()).toEqual(['needs'])
  })

  it("takes an orchestrator's finished turn down while its pane is on show in front, and no other's", async () => {
    const pane = (terminal: string, runner = 'run-1') => note({ pane: { runner, terminal } })
    const up = { mine: pane('t-1'), next: pane('t-2'), theirs: pane('t-1', 'run-2'), generic: note({ open: '/' }), red: note({ red: { runner: 'run-1', workspace: 'w-1' } }) }
    const closed = async () => {
      await new Promise(done => setTimeout(done))
      return Object.entries(up).filter(([, n]) => n.closed).map(([name]) => name)
    }
    const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' as DocumentVisibilityState })
    const turn = (to: DocumentVisibilityState) => {
      page.visibilityState = to
      page.dispatchEvent(new Event('visibilitychange'))
    }
    const show = (terminal: string) => onShow({ runner: 'run-1', terminal }, page as never, async () => ({ getNotifications: async () => Object.values(up) }))
    // Behind another window, nobody has read it.
    const leave = show('t-1')
    expect(await closed()).toEqual([])
    turn('visible')
    expect(await closed()).toEqual(['mine'])
    // One that came while it was on show goes as the pane is left, or the page is.
    up.mine = pane('t-1')
    leave()
    expect(await closed()).toEqual(['mine'])
    up.mine = pane('t-1')
    turn('hidden')
    expect(await closed()).toEqual([])
    show('t-2')
    turn('visible')
    expect(await closed()).toEqual(['next'])
  })
})
