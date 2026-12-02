// Does a real browser get a server-reflexive candidate from a given STUN URL?
//
//   node test/browser/stun-probe.mjs [--engines chromium,firefox]
//
// Each engine gathers ICE with ONE STUN server and no TURN, and the result is
// how many `srflx` candidates it produced. A srflx candidate exists only if the
// STUN server answered a Binding request, so this is the browser's own word
// that the URL works. `stun:stun.cloudflare.com:3477` is the control: nothing
// answers there, so it must give none, or the probe cannot tell a working URL
// from a broken one. Exits non-zero if any case disagrees with its expectation.
//
// Not WebKit by default: Playwright's macOS WebKit (27.2, Dec 2 2026) gathers
// only mDNS host candidates and never finishes gathering, with Cloudflare's
// STUN or Google's, so it fails every case that expects an answer. That is the
// engine build, not the server; `--engines webkit` shows it.
//
// Prints no address: the candidate line carries this host's public address.
// (ov-1558: the relay advertises stun:stun.cloudflare.com:443 to every browser.)

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { launch, removeScratch } from './walk-parts.mjs'
const CASES = [
  { url: 'stun:stun.cloudflare.com:3478', expect: true },
  { url: 'stun:stun.cloudflare.com:443', expect: true },
  { url: 'stun:stun.cloudflare.com:3477', expect: false },
]

const at = process.argv.indexOf('--engines')
const engines = (at > 0 ? process.argv[at + 1] : 'chromium,firefox').split(',').filter(Boolean)

async function gather(page, url) {
  return page.evaluate(async url => {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: url }] })
    pc.createDataChannel('probe')
    const kinds = []
    const done = new Promise(resolve => {
      pc.onicecandidate = e => (e.candidate ? kinds.push(/ typ (\w+)/.exec(e.candidate.candidate)?.[1] ?? '?') : resolve())
      setTimeout(resolve, 8000)
    })
    await pc.setLocalDescription(await pc.createOffer())
    await done
    pc.close()
    return kinds
  }, url)
}

const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH || tmpdir(), 'stun-probe-'))
let failed = 0
for (const name of engines) {
  const browser = await launch(name, scratch)
  const page = await browser.newPage()
  await page.goto('about:blank')
  const version = browser.version()
  for (const { url, expect } of CASES) {
    const kinds = await gather(page, url)
    const srflx = kinds.filter(k => k === 'srflx').length
    const ok = (srflx > 0) === expect
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} ${version}: ${url} -> ${srflx} srflx of ${kinds.length} candidates (expected ${expect ? 'some' : 'none'})`)
  }
  await browser.close()
}
removeScratch(scratch)
process.exit(failed ? 1 : 0)
