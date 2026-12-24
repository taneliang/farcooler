/// The SharedWorker's script (ov-1898): the browser's parts for hub.ts. Built
/// as a file of its own, and loaded only by a browser that keeps a worker
/// across a reload (page.ts).

import init, { openLink } from 'fc-web'

import { Hub } from './hub'

function start(): Hub {
  let loading: Promise<unknown> | undefined
  return new Hub({
    async openLink(conn, key, sign, wasm, sessionKey, enrolls) {
      loading ??= wasm().then(bytes => init({ module_or_path: bytes })).catch(e => {
        loading = undefined
        throw e
      })
      await loading
      return await openLink(conn, key.hostKey, key.user, key.keyLine, sign, sessionKey?.line, sessionKey?.sign, enrolls)
    },
    // The tab holds the lock for as long as it lives, so this gets it when the
    // tab goes, however it goes.
    gone: async name => void (await navigator.locks.request(name, () => {})),
  })
}

const hub = start()
;(globalThis as unknown as { onconnect: (e: MessageEvent) => void }).onconnect = e => hub.add(e.ports[0]!)
