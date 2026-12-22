// Talking to the orchestrator from any device (ov-2034): a message sent from a
// device that isn't the terminal's writer takes the lease and goes, and the
// device it was taken from keeps its draft and says it only watches, until it
// sends again. Two devices over one fake runner's lease, each through the
// real link, transport, actions and store.

import { describe, expect, it } from 'vitest'

import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import { Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { runnerLink, type LinkedRunner } from '../src/client/glacier-link'

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const delay: Delay = { after: () => () => {} }
const TOOK = 'Another client took over this terminal.'
const BUSY = 'Another client is writing to this terminal.'

/// One runner's lease on terminal `orch`, as farcoolerd keeps it (terminal_writers.rs): a write with no writer takes
/// it, Watch registers and claims an empty one, Take Over moves it and tells the other watchers.
function runnerWithLease() {
  const lease = { writer: null as string | null, watching: new Set<string>(), displaced: new Set<string>(), agentDown: false }
  const told = new Map<string, (terminal: string | null) => void>()
  const sent: [string, string][] = []
  const calls: [string, string][] = []
  const view = (me: string) => JSON.stringify(lease.writer === me
    ? { writable: true, label: 'Writer', reason: '', action: null }
    : { writable: false, label: 'Viewer', reason: lease.displaced.has(me) ? TOOK : BUSY, action: { label: 'Take Over', intent: 'take-over' } })
  const take = (me: string) => {
    if (lease.writer && lease.writer !== me) lease.displaced.add(lease.writer)
    lease.writer = me
    lease.displaced.delete(me)
    for (const other of lease.watching) if (other !== me) told.get(other)?.('orch')
  }
  const device = (me: string): LinkedRunner => ({
    subscribe: () => {},
    terminals: async () => '[]',
    needsYou: async () => '{"items":[]}',
    boardSummary: async () => '{}',
    compose: async (_terminal, text) => {
      if (lease.writer && lease.writer !== me) {
        throw Object.assign(new Error('refused'), { what: lease.displaced.has(me) ? 'writer_taken_over' : 'writer_busy' })
      }
      if (!lease.writer) take(me)
      // farcoolerd admits the write to the lease before the agent's checks.
      if (lease.agentDown) throw Object.assign(new Error('refused'), { what: 'not_running' })
      sent.push([me, text])
      return false
    },
    terminal_writer: async (_terminal, action) => {
      calls.push([me, action])
      if (action === 'take-over' && lease.writer !== me) take(me)
      if (action === 'watch') {
        lease.watching.add(me)
        if (!lease.writer) take(me)
      }
      return view(me)
    },
    on_terminal_writer_change: listener => { if (listener) told.set(me, listener); else told.delete(me) },
  })
  return { lease, sent, calls, device }
}

function on(runner: LinkedRunner) {
  const transport = new PushTransport(delay)
  const store = new Store()
  transport.connect(runnerLink(runner, { agents: () => '{"changes":{}}', needs: () => '{"changes":{}}' } as never))
  const actions = new Actions(store, transport)
  return { store, actions, transport, viewing: () => store.read().ui.viewing.orch }
}

describe('the orchestrator from any device', () => {
  it('takes the lease when the phone sends, and the laptop keeps its draft as viewer', async () => {
    const fake = runnerWithLease()
    const laptop = on(fake.device('laptop'))
    const phone = on(fake.device('phone'))
    laptop.actions.watchWriter('orch')
    phone.actions.watchWriter('orch')
    await settle()
    // Neither has written: neither registers, claims or says anything.
    expect(fake.lease.writer).toBe(null)
    expect(fake.calls.filter(([, action]) => action !== 'status')).toEqual([])

    expect(await laptop.actions.say('orch', 'What needs me today?')).toBe(null)
    await settle()
    expect(fake.lease.writer).toBe('laptop')
    expect(laptop.viewing()).toBeUndefined()
    // The phone hasn't written there, so says nothing of the laptop's hold on it.
    expect(phone.viewing()).toBeUndefined()
    laptop.actions.draft('w', { text: 'half a thought' })

    // The phone's Send takes the orchestrator and the message goes: no Retry, no tap.
    expect(await phone.actions.say('orch', 'Anything blocked?')).toBe(null)
    await settle()
    expect(fake.sent).toEqual([['laptop', 'What needs me today?'], ['phone', 'Anything blocked?']])
    expect(fake.lease.writer).toBe('phone')
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
    expect(laptop.store.read().ui.drafts.w?.text).toBe('half a thought')
    expect(phone.viewing()).toBeUndefined()

    // And the laptop's next message takes it back, the phone now the viewer.
    expect(await laptop.actions.say('orch', 'Thanks')).toBe(null)
    await settle()
    expect(fake.lease.writer).toBe('laptop')
    expect(laptop.viewing()).toBeUndefined()
    expect(phone.viewing()).toBe(`Viewer · ${TOOK}`)
  })

  it('keeps the refusal, for Retry, when the runner keeps no lease to take', async () => {
    const fake = runnerWithLease()
    const { terminal_writer: _, on_terminal_writer_change: __, ...older } = fake.device('phone')
    fake.lease.writer = 'laptop'
    const phone = on(older)
    expect(await phone.actions.say('orch', 'Anything blocked?')).toBe('writer_busy')
    expect(fake.sent).toEqual([])
  })

  it('counts a message the agent refused as written: the lease was the device’s all the same', async () => {
    const fake = runnerWithLease()
    fake.lease.agentDown = true
    const laptop = on(fake.device('laptop'))
    const phone = on(fake.device('phone'))
    laptop.actions.watchWriter('orch')
    phone.actions.watchWriter('orch')
    expect(await laptop.actions.say('orch', 'one')).toBe('not_running')
    // Past the lease, the phone meets what the laptop met: the agent's own answer, not the lease's.
    expect(await phone.actions.say('orch', 'two')).toBe('not_running')
    await settle()
    expect(fake.lease.writer).toBe('phone')
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
    expect(phone.viewing()).toBeUndefined()
  })

  it('still says viewer when the link is made again over the same connection', async () => {
    const fake = runnerWithLease()
    const runner = fake.device('laptop')
    const transport = new PushTransport(delay)
    const store = new Store()
    const actions = new Actions(store, transport)
    const writtenTo = new Set<string>()
    const link = () => transport.connect(runnerLink(runner, { agents: () => '{"changes":{}}', needs: () => '{"changes":{}}' } as never, [], '', '', writtenTo))
    link()
    actions.watchWriter('orch')
    await actions.say('orch', 'one')
    await settle()
    // Another runner joined behind this one.
    link()
    await on(fake.device('phone')).actions.say('orch', 'two')
    await settle()
    expect(store.read().ui.viewing.orch).toBe(`Viewer · ${TOOK}`)
  })

  it('stops saying viewer once the pane no longer watches', async () => {
    const fake = runnerWithLease()
    const laptop = on(fake.device('laptop'))
    const phone = on(fake.device('phone'))
    const stop = laptop.actions.watchWriter('orch')
    await laptop.actions.say('orch', 'one')
    await phone.actions.say('orch', 'two')
    await settle()
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
    stop()
    expect(laptop.viewing()).toBeUndefined()
  })
})
