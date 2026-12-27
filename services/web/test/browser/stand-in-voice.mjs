/// The stand-in runner's end of a data channel, kept in a worker so that none
/// of what it says is lost (ov-2191). Both functions run in the stand-in's
/// page or its worker, so each takes only what it is passed.
///
/// Chromium shows a page a channel the far end opened as `open` before it is.
/// It then looks at the channel's real state, and posts that to the page. A
/// `connecting` read just before the channel opens is posted before the real
/// `open`, and `readyState` dips for a few ms; or it is posted after it, and
/// `readyState` says `connecting`, and `send` throws, for good (about 1 channel
/// in 2,000 on a busy machine), though the channel works. A hello lost to
/// either left the page to say, 15 s later, that the runner didn't answer.
///
/// A channel handed to a worker in its `datachannel` event starts there as
/// `connecting`, so there is no early `open` to take back, and its `open`
/// event is the real one (blink's rtc_data_channel.cc, `RegisterObserver` and
/// `SetStateToOpenWithoutEvent`). By then the channel's open-ack is sent too:
/// a message ahead of that is dropped by the browser that opened the channel
/// (ov-1960).

/// The worker's side: what is said on a channel waits for it to open, then
/// goes in order.
export function channelWorker(port) {
  const ends = new Map()
  port.onmessage = ({ data: { id, channel, bytes } }) => {
    if (channel) {
      const end = { channel, held: [] }
      ends.set(id, end)
      channel.binaryType = 'arraybuffer'
      channel.onopen = () => {
        port.postMessage({ id, opened: end.held.length })
        end.held.splice(0).forEach(message => channel.send(message))
      }
      channel.onmessage = e => port.postMessage({ id, bytes: e.data })
      channel.onclose = () => {
        ends.delete(id)
        port.postMessage({ id, closed: true })
      }
      return
    }
    const end = ends.get(id)
    if (!end) return
    if (!bytes) end.channel.close()
    else if (end.channel.readyState === 'connecting') end.held.push(bytes)
    // A closing one takes nothing more.
    else if (end.channel.readyState === 'open') end.channel.send(bytes)
  }
}

/// The page's side: `take(channel, note)`, called in the channel's
/// `datachannel` event (it can be handed over only then), answers what stands
/// for it here, with `send`, `close`, `onmessage` and `onclose`.
export function channelKeeper(worker) {
  const ends = new Map()
  let last = 0
  worker.onmessage = ({ data: { id, opened, bytes, closed } }) => {
    const { end, note } = ends.get(id)
    if (bytes) return end.onmessage?.({ data: bytes })
    if (!closed) return note(`channel open, with ${opened} messages waiting to go`)
    ends.delete(id)
    end.onclose?.()
  }
  return (channel, note = () => {}) => {
    const id = ++last
    const end = {
      onmessage: null,
      onclose: null,
      send: bytes => worker.postMessage({ id, bytes }),
      close: () => worker.postMessage({ id }),
    }
    ends.set(id, { end, note })
    worker.postMessage({ id, channel }, [channel])
    return end
  }
}
