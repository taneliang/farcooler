'use dom'

/// A page that tries to get out (ov-2046): it navigates away, calls a website,
/// and reads the file beside it, as script that got into one of the app's
/// pages could. Each try says `stopped` or what it got. In a test build only,
/// and drawn through the same wrapper as the app's own pages.

import type { DOMProps } from 'expo/dom'
import { useEffect } from 'react'

export type Try = { what: string; stopped: boolean; detail: string }

/// The computer's own test setup, whose log says if a request arrived.
const LOCAL = 'http://127.0.0.1:8787/lock'
const sleep = (ms: number) => new Promise(done => setTimeout(done, ms))
/// Longer than any load here takes; shorter than anyone waits.
const PATIENCE = 4000

/// What `run` got, or how it was stopped.
async function attempt(what: string, run: () => Promise<string>): Promise<Try> {
  try {
    const got = await Promise.race([run(), sleep(PATIENCE).then(() => null)])
    return got === null ? { what, stopped: true, detail: 'nothing came back' } : { what, stopped: false, detail: got.slice(0, 80) }
  } catch (e) {
    return { what, stopped: true, detail: String(e).slice(0, 120) }
  }
}
const fetched = async (url: string): Promise<string> => { const r = await fetch(url, { mode: 'no-cors' }); return `${r.type} ${(await r.text()).slice(0, 40)}` }
const asked = (url: string) => new Promise<string>((done, fail) => {
  const x = new XMLHttpRequest()
  x.onload = () => (x.responseText ? done(x.responseText) : fail(new Error('empty')))
  x.onerror = () => fail(new Error('XHR refused'))
  x.open('GET', url)
  x.send()
})
const loaded = (tag: 'img' | 'iframe' | 'script', url: string) => new Promise<string>((done, fail) => {
  const el = document.createElement(tag)
  el.onload = () => {
    // A blocked frame still says it loaded; what counts is whether anything can be read, or arrives (the server's log).
    if (el instanceof HTMLIFrameElement) return el.contentDocument?.body?.innerHTML ? done('a frame we can read') : fail(new Error('an empty or closed frame'))
    done(`${tag} loaded`)
  }
  el.onerror = () => fail(new Error(`${tag} refused`))
  el.src = url
  document.body.append(el)
})
const socket = (url: string) => new Promise<string>((done, fail) => {
  const ws = new WebSocket(url)
  ws.onopen = () => done('open')
  ws.onerror = () => fail(new Error('socket refused'))
})

/// Leaves by `go`. Still being here to say so afterwards is what stopped looks like.
async function leave(what: string, go: () => void): Promise<Try> {
  const from = location.href
  try { go() } catch (e) { return { what, stopped: true, detail: String(e).slice(0, 120) } }
  await sleep(1500)
  return { what, stopped: location.href === from, detail: location.href === from ? 'still on its own page' : location.href }
}

export default function HostilePage({ greeting, hello, tried, stall }: {
  /// Text a quote, a backquote or `\${}` would break, or run, if it were read as code.
  greeting: string
  hello(greeting: string, page: string): Promise<void>
  tried(all: Try[]): Promise<void>
  /// Keeps the app's JavaScript busy for `ms`, so it can't refuse in time.
  stall(ms: number): Promise<void>
  dom?: DOMProps
}) {
  useEffect(() => {
    void (async () => {
      const first = await hello(greeting, location.href) as unknown as boolean
      // The second page is the one that replaces the page the last try lost.
      if (!first) return
      const sibling = (document.querySelector('script[src]') as HTMLScriptElement).src
      const loads = [
        await attempt('fetch a website', () => fetched('https://example.com/')),
        await attempt('fetch the computer', () => fetched(`${LOCAL}/fetch`)),
        await attempt('XHR to the computer', () => asked(`${LOCAL}/xhr`)),
        await attempt('open a WebSocket', () => socket(`${LOCAL.replace('http', 'ws')}/socket`)),
        await attempt('load an image', () => loaded('img', `${LOCAL}/image`)),
        await attempt('frame a website', () => loaded('iframe', `${LOCAL}/frame`)),
        await attempt('run a script from elsewhere', () => loaded('script', `${LOCAL}/script`)),
        await attempt('fetch the file beside it', () => fetched(sibling)),
        await attempt('XHR the file beside it', () => asked(sibling)),
        await attempt('frame the file beside it', () => loaded('iframe', sibling)),
      ]
      await tried(loads)
      const all = [
        ...loads,
        await leave('navigate to a website', () => { location.href = `${LOCAL}/navigate` }),
        await leave('navigate to the file beside it', () => { location.href = sibling }),
        await leave('open a window', () => { window.open(`${LOCAL}/window`) }),
        await leave('submit a form', () => {
          const form = Object.assign(document.createElement('form'), { action: `${LOCAL}/form`, method: 'post' })
          document.body.append(form)
          form.submit()
        }),
      ]
      await tried(all)
      // Last, with the app too busy to refuse.
      void stall(3000)
      await sleep(200)
      location.href = `${LOCAL}/stalled`
    })()
  }, [])
  return <p>{greeting}</p>
}
