import { expect, test } from 'vitest'

// @ts-expect-error: a walk's helper, in plain JavaScript.
import { channelKeeper, channelWorker } from './browser/stand-in-voice.mjs'

/// A channel whose state the test sets, as the worker has it: `connecting`
/// until its `open` event.
class Channel {
  readyState = 'connecting'
  sent: string[] = []
  onopen = () => {}
  onclose = () => {}
  onmessage = (_: { data: string }) => {}
  send(message: string) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError')
    this.sent.push(message)
  }
  close() {
    this.readyState = 'closed'
    this.onclose()
  }
  opens() {
    this.readyState = 'open'
    this.onopen()
  }
}

/// The page's side and the worker's, joined, and `channel` handed across. The
/// page's own object is one Chromium left at `connecting` for good: only its
/// place in the transfer list may be used.
function taken() {
  const channel = new Channel()
  const stuck = new Proxy({}, { get: (_, key) => { throw new Error(`the page used its own channel's ${String(key)}`) } })
  const inWorker: any = { postMessage: (data: unknown) => worker.onmessage({ data }) }
  const worker: any = {
    postMessage: (data: any, transfer?: unknown[]) => {
      if (data.channel) expect(transfer?.[0]).toBe(stuck)
      inWorker.onmessage({ data: data.channel ? { ...data, channel } : data })
    },
  }
  channelWorker(inWorker)
  const notes: string[] = []
  const end = channelKeeper(worker)(stuck, (what: string) => notes.push(what))
  return { channel, end, notes }
}

test('what is said before the channel opens is sent once it does, in order', () => {
  const { channel, end, notes } = taken()
  end.send('hello')
  end.send('banner')
  expect(channel.sent).toEqual([])
  channel.opens()
  end.send('more')
  expect(channel.sent).toEqual(['hello', 'banner', 'more'])
  expect(notes).toEqual(['channel open, with 2 messages waiting to go'])
})

test('what the far end says is heard, before the open event too', () => {
  const { channel, end } = taken()
  const heard: string[] = []
  end.onmessage = (e: { data: string }) => heard.push(e.data)
  channel.onmessage({ data: 'early' })
  channel.opens()
  channel.onmessage({ data: 'late' })
  expect(heard).toEqual(['early', 'late'])
})

test('either end closing is heard once, and a closed channel is told nothing', () => {
  for (const close of ['page', 'far']) {
    const { channel, end } = taken()
    let closed = 0
    end.onclose = () => closed++
    channel.opens()
    if (close === 'page') end.close()
    else channel.close()
    end.send('goodbye')
    end.close()
    expect(closed).toBe(1)
    expect(channel.sent).toEqual([])
  }
})

test('a closing channel is told nothing', () => {
  const { channel, end } = taken()
  channel.opens()
  channel.readyState = 'closing'
  end.send('goodbye')
  expect(channel.sent).toEqual([])
})
