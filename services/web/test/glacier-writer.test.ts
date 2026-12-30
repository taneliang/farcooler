// Talking to the orchestrator from any device (ov-2034): a message sent from a
// device that isn't the terminal's writer takes the lease and goes, and the
// device it was taken from keeps its draft and says it only watches, until it
// sends again. Two devices over one fake runner's lease, each through the
// real link, transport, actions and store.

import { afterEach, describe, expect, it, vi } from 'vitest'

import { PushTransport, type Delay } from '@farcooler/glacier-core/protocol/push'
import { Store } from '@farcooler/glacier-core/store/store'
import { Actions } from '@farcooler/glacier-core/sync/actions'
import { runnerLinks, type LinkedRunner } from '../src/client/glacier-link'
import { writerFeed } from '../src/client/runner-events'
import { TerminalWriter } from '../src/client/terminal-writer'

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0)) }
const delay: Delay = { after: () => () => {} }
const TOOK = 'Another client took over this terminal.'
const BUSY = 'Another client is writing to this terminal.'
const FREE = 'This terminal is available for input.'

/// One runner's lease on terminal `orch`, as farcoolerd keeps it (terminal_writers.rs): a write with no writer takes
/// it, Watch registers and claims an empty one, Take Over moves it and tells the other watchers. A lease Watch gave
/// blocks no message until its device writes, and a device that sent past it takes it by watching (ov-1718);
/// and Release drops the connection from the watchers and empties a lease it holds. Each connection is its own `me`;
/// `drop` ends one, with its watch, its lease and what it was displaced from.
function runnerWithLease() {
  const lease = { writer: null as string | null, viewing: false, passed: new Set<string>(), watching: new Set<string>(), displaced: new Set<string>(), agentDown: false, failing: false }
  const told = new Map<string, (terminal: string | null) => void>()
  const sent: [string, string][] = []
  const calls: [string, string][] = []
  const view = (me: string) => JSON.stringify(lease.writer === me
    ? { writable: true, label: 'Writer', reason: '', action: null }
    : !lease.writer ? { writable: false, label: 'Viewer', reason: lease.displaced.has(me) ? TOOK : FREE, action: { label: 'Request Input', intent: 'claim' } }
    : { writable: false, label: 'Viewer', reason: lease.displaced.has(me) ? TOOK : BUSY, action: { label: 'Take Over', intent: 'take-over' } })
  const take = (me: string) => {
    if (lease.writer && lease.writer !== me) lease.displaced.add(lease.writer)
    lease.writer = me
    lease.viewing = false
    lease.passed.delete(me)
    lease.displaced.delete(me)
    for (const other of lease.watching) if (other !== me) told.get(other)?.('orch')
  }
  const empty = (me: string) => {
    lease.watching.delete(me)
    if (lease.writer !== me) return
    lease.writer = null
    for (const other of lease.watching) told.get(other)?.('orch')
  }
  const drop = (me: string) => {
    lease.displaced.delete(me)
    lease.passed.delete(me)
    empty(me)
    told.delete(me)
  }
  const device = (me: string): LinkedRunner => ({
    subscribe: () => {},
    terminals: async () => '[]',
    needsYou: async () => '{"items":[]}',
    boardSummary: async () => '{}',
    compose: async (_terminal, text) => {
      if (lease.writer && lease.writer !== me && lease.viewing) lease.passed.add(me)
      else if (lease.writer && lease.writer !== me) {
        throw Object.assign(new Error('refused'), { what: lease.displaced.has(me) ? 'writer_taken_over' : 'writer_busy' })
      }
      if (!lease.writer) take(me)
      if (lease.writer === me) lease.viewing = false
      // farcoolerd admits the write to the lease before the agent's checks.
      if (lease.agentDown) throw Object.assign(new Error('refused'), { what: 'not_running' })
      sent.push([me, text])
      return false
    },
    terminal_writer: async (_terminal, action) => {
      calls.push([me, action])
      if (lease.failing) throw new Error('refused')
      if (action === 'take-over' && lease.writer !== me) take(me)
      if (action === 'watch') {
        lease.watching.add(me)
        if (!lease.writer) {
          take(me)
          lease.viewing = true
        } else if (lease.writer !== me && lease.viewing && lease.passed.has(me)) take(me)
      }
      if (action === 'release') empty(me)
      return view(me)
    },
    on_terminal_writer_change: listener => { if (listener) told.set(me, listener); else told.delete(me) },
  })
  return { lease, sent, calls, device, drop }
}

/// Another terminal of this page's on the same connection: its real TerminalWriter, over elements that only hold what they are given.
function split(runner: LinkedRunner) {
  const made: { hidden?: boolean; onclick?: (() => void) | null }[] = []
  vi.stubGlobal('document', { createElement: () => { const element = { setAttribute() {}, append() {}, prepend() {} }; made.push(element); return element } })
  const shared = Object.assign(runner, { terminal_writer_supported: () => true }) as never
  let input = ''
  const writer = new TerminalWriter({ prepend() {} } as never, 'orch', next => { input = next }, error => error.message, () => true)
  const stop = writerFeed(shared).listen(() => writer.refresh())
  writer.show(shared)
  // The bar's button is the fourth element it makes.
  return { input: () => input, takeOver: () => made[3].onclick?.(), close: () => { stop(); writer.show(null) } }
}

/// A device's page on `runner`. `connect` puts another connection in front, as mountFrame does after a lost one.
function on(runner: LinkedRunner) {
  const transport = new PushTransport(delay)
  const store = new Store()
  const linkTo = runnerLinks({ agents: () => '{"changes":{}}', needs: () => '{"changes":{}}' } as never)
  const connect = (to: LinkedRunner) => transport.connect(linkTo(to))
  connect(runner)
  const actions = new Actions(store, transport)
  return { store, actions, connect, viewing: () => store.read().ui.viewing.orch }
}

describe('the orchestrator from any device', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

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

  it('sends past a writer who keeps the lease, and is no viewer for it (ov-2235)', async () => {
    const fake = runnerWithLease()
    const laptop = on(fake.device('laptop'))
    const runner = fake.device('phone')
    // A runner that lets a message past: it says why this page holds nothing.
    const phone = on({
      ...runner,
      compose: async (_terminal, text) => { fake.sent.push(['phone', text]); return false },
      terminal_writer: async (terminal, action) => {
        const state = JSON.parse(await runner.terminal_writer!(terminal, action))
        return JSON.stringify({ ...state, why: state.writable ? '' : state.reason === TOOK ? 'writer_taken_over' : 'writer_busy' })
      },
    })
    laptop.actions.watchWriter('orch')
    phone.actions.watchWriter('orch')
    await laptop.actions.say('orch', 'one')
    expect(await phone.actions.say('orch', 'two')).toBe(null)
    await settle()
    expect(fake.lease.writer).toBe('laptop')
    expect(fake.calls).not.toContainEqual(['phone', 'take-over'])
    expect([laptop.viewing(), phone.viewing()]).toEqual([undefined, undefined])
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
    const laptop = on(runner)
    laptop.actions.watchWriter('orch')
    await laptop.actions.say('orch', 'one')
    await settle()
    // Another runner joined behind this one.
    laptop.connect(runner)
    await on(fake.device('phone')).actions.say('orch', 'two')
    await settle()
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
  })

  /// The laptop wrote, and maybe lost the terminal to the phone, before its connection dropped.
  async function written(taken: boolean) {
    const fake = runnerWithLease()
    const laptop = on(fake.device('laptop'))
    const phone = on(fake.device('phone'))
    laptop.actions.watchWriter('orch')
    phone.actions.watchWriter('orch')
    await laptop.actions.say('orch', 'one')
    if (taken) await phone.actions.say('orch', 'two')
    await settle()
    expect(laptop.viewing()).toBe(taken ? `Viewer · ${TOOK}` : undefined)
    fake.drop('laptop')
    return { fake, laptop, phone, again: fake.device('laptop again') }
  }

  it('says viewer when the phone sends after the laptop reconnected', async () => {
    const { fake, laptop, phone, again } = await written(false)
    laptop.connect(again)
    await settle()
    expect(laptop.viewing()).toBeUndefined()
    await phone.actions.say('orch', 'two')
    await settle()
    expect(fake.lease.writer).toBe('phone')
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
  })

  it('says viewer when the phone sent while the laptop was away, and takes nothing back by reconnecting', async () => {
    const { fake, laptop, phone, again } = await written(false)
    await phone.actions.say('orch', 'two')
    laptop.connect(again)
    await settle()
    expect(fake.lease.writer).toBe('phone')
    expect(laptop.viewing()).toBe(`Viewer · ${BUSY}`)
  })

  it('stops saying viewer after a reconnect once the phone leaves', async () => {
    const { fake, laptop, again } = await written(true)
    laptop.connect(again)
    await settle()
    expect(laptop.viewing()).toBe(`Viewer · ${BUSY}`)
    fake.drop('phone')
    await settle()
    expect(laptop.viewing()).toBeUndefined()
    // And the split opened then agrees with the pane.
    const opened = split(again)
    await settle()
    expect([fake.lease.writer, opened.input(), laptop.viewing()]).toEqual(['laptop again', 'writable', undefined])
  })

  it('stops saying viewer when the phone left while the laptop was away', async () => {
    const { fake, laptop, again } = await written(true)
    fake.drop('phone')
    laptop.connect(again)
    await settle()
    expect(laptop.viewing()).toBeUndefined()
  })

  it('stops saying viewer over a replacement that keeps no lease', async () => {
    const { laptop, again } = await written(true)
    const { terminal_writer: _, on_terminal_writer_change: __, ...older } = again
    laptop.connect(older)
    expect(laptop.viewing()).toBeUndefined()
  })

  it('tries a failed watch again, or nothing would tell the laptop', async () => {
    const { fake, laptop, phone, again } = await written(false)
    vi.useFakeTimers()
    fake.lease.failing = true
    laptop.connect(again)
    await vi.advanceTimersByTimeAsync(0)
    fake.lease.failing = false
    await vi.advanceTimersByTimeAsync(2_000)
    await phone.actions.say('orch', 'two')
    await vi.advanceTimersByTimeAsync(0)
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
  })

  it('still says viewer after the orchestrator was opened in a split and closed', async () => {
    const fake = runnerWithLease()
    const runner = fake.device('laptop')
    const laptop = on(runner)
    const phone = on(fake.device('phone'))
    laptop.actions.watchWriter('orch')
    phone.actions.watchWriter('orch')
    await laptop.actions.say('orch', 'one')
    await settle()
    const opened = split(runner)
    await settle()
    opened.close()
    await settle()
    // The pane still writes there: closing the split ends neither its lease nor its watch.
    expect(fake.lease.writer).toBe('laptop')
    await phone.actions.say('orch', 'two')
    await settle()
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
    await laptop.actions.say('orch', 'three')
    await phone.actions.say('orch', 'four')
    await settle()
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
  })

  it('says viewer when the first message was sent with the split open', async () => {
    const fake = runnerWithLease()
    const runner = fake.device('laptop')
    const laptop = on(runner)
    laptop.actions.watchWriter('orch')
    const opened = split(runner)
    await settle()
    await laptop.actions.say('orch', 'one')
    await settle()
    opened.close()
    await settle()
    await on(fake.device('phone')).actions.say('orch', 'two')
    await settle()
    expect(laptop.viewing()).toBe(`Viewer · ${TOOK}`)
  })

  it('sends past a laptop that only shows the orchestrator, and is the writer after', async () => {
    const fake = runnerWithLease()
    const opened = split(fake.device('laptop'))
    await settle()
    expect([fake.lease.writer, opened.input()]).toEqual(['laptop', 'writable'])
    const phone = on(fake.device('phone'))
    phone.actions.watchWriter('orch')
    expect(await phone.actions.say('orch', 'Anything blocked?')).toBe(null)
    await settle()
    expect(fake.calls).not.toContainEqual(['phone', 'take-over'])
    expect(fake.lease.writer).toBe('phone')
    expect(phone.viewing()).toBeUndefined()
    expect(opened.input()).toBe('viewing')
  })

  it('gives the lease up when a split closes over a pane that never wrote', async () => {
    const fake = runnerWithLease()
    const runner = fake.device('laptop')
    on(runner).actions.watchWriter('orch')
    const opened = split(runner)
    await settle()
    expect(fake.lease.writer).toBe('laptop')
    opened.close()
    await settle()
    expect(fake.lease.writer).toBe(null)
    expect(fake.lease.watching.size).toBe(0)
  })

  it('keeps the pane and the split saying the same when either takes the orchestrator back', async () => {
    const fake = runnerWithLease()
    const runner = fake.device('laptop')
    const laptop = on(runner)
    const phone = on(fake.device('phone'))
    laptop.actions.watchWriter('orch')
    await laptop.actions.say('orch', 'one')
    const opened = split(runner)
    await phone.actions.say('orch', 'two')
    await settle()
    expect([laptop.viewing(), opened.input()]).toEqual([`Viewer · ${TOOK}`, 'viewing'])
    // The runner doesn't tell a connection what it did itself.
    opened.takeOver()
    await settle()
    expect([laptop.viewing(), opened.input()]).toEqual([undefined, 'writable'])
    await phone.actions.say('orch', 'three')
    await settle()
    await laptop.actions.say('orch', 'four')
    await settle()
    expect([laptop.viewing(), opened.input()]).toEqual([undefined, 'writable'])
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
