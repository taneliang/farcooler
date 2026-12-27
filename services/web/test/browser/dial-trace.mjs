// Both ends of every dial a walk makes, on one clock (ov-2191). A part that
// stops prints it: "studio didn't answer" on the screen says that a dial was
// lost, and this says where.

const from = Date.now()
const lines = []

/// Note `what` happened at `who`: page, relay, runner, or splice.
export function trace(who, what) {
  lines.push(`${((Date.now() - from) / 1000).toFixed(3).padStart(8)} ${who.padEnd(7)} ${what}`)
}

/// The last `count` lines.
export const traced = (count = 400) => lines.slice(-count)

/// In a page, before its own script: say what each peer connection and data
/// channel did, to the function `fcTrace` the walk exposes. Messages are named
/// by size and first byte, which in a kept stream is their kind (keep-stream.ts).
export function tracePeers() {
  const Base = globalThis.RTCPeerConnection
  if (!Base || !globalThis.fcTrace) return
  const page = Math.random().toString(36).slice(2, 6)
  let made = 0
  const said = what => void globalThis.fcTrace(what).catch(() => {})
  const named = data => `${data.byteLength} B, kind ${new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0)[0]}`
  globalThis.RTCPeerConnection = class extends Base {
    constructor(...args) {
      super(...args)
      const id = `${page}#${++made}`
      const say = what => said(`${id} ${what}`)
      say('made')
      this.addEventListener('connectionstatechange', () => say(this.connectionState))
      const close = this.close.bind(this)
      this.close = () => (say('close()'), close())
      const create = this.createDataChannel.bind(this)
      this.createDataChannel = (...how) => {
        const channel = create(...how)
        // The first few each way are the hello and the SSH banners.
        let heard = 0
        let sent = 0
        channel.addEventListener('open', () => say(`channel open, ${channel.protocol || 'bare'}`))
        channel.addEventListener('close', () => say(`channel closed after ${heard} heard, ${sent} sent`))
        channel.addEventListener('message', e => ++heard <= 6 && say(`heard ${named(e.data)}`))
        const send = channel.send.bind(channel)
        channel.send = data => (++sent <= 6 && say(`sent ${named(data)}`), send(data))
        return channel
      }
    }
  }
}

/// Say what goes wrong in the shared connection's worker (src/client/shared),
/// where SSH runs. Playwright has no events for a SharedWorker, so an error
/// that ends a login in there is on no page and in no log.
export async function traceWorkers(context) {
  const cdp = await context.newCDPSession(context.pages()[0] ?? (await context.newPage()))
  const attached = new Set()
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const { method, params } = JSON.parse(message)
    if (method === 'Runtime.exceptionThrown') trace('worker', `threw ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`)
    if (method === 'Runtime.consoleAPICalled') trace('worker', `${params.type}: ${params.args.map(a => a.value ?? a.description).join(' ')}`)
  })
  const attach = async ({ targetInfo: { type, targetId } }) => {
    if (type !== 'shared_worker' || attached.has(targetId)) return
    attached.add(targetId)
    trace('worker', `started ${targetId.slice(0, 6)}`)
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false })
    await cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id: 1, method: 'Runtime.enable' }) })
  }
  cdp.on('Target.targetCreated', target => void attach(target).catch(() => {}))
  cdp.on('Target.targetDestroyed', ({ targetId }) => attached.delete(targetId) && trace('worker', `gone ${targetId.slice(0, 6)}`))
  await cdp.send('Target.setDiscoverTargets', { discover: true })
}
