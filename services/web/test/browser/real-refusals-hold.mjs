#!/usr/bin/env node
// Holds one scratch Chrome window on the real canary app, with a virtual
// passkey, so the refusals of ov-1657 can be shown against the real runner
// (reports/ov-1657/report.md).
//
//   node test/browser/real-refusals-hold.mjs DIR [URL]
//
// - **A scratch profile.** DIR/profile is a fresh Chrome profile. Nothing of
//   the owner's own Chrome is read or touched.
// - **A virtual passkey.** A CDP WebAuthn authenticator answers every passkey
//   prompt in the window, so the device key this profile enrolls is a new
//   scratch key, never the owner's synced one. That key may be revoked, and
//   made to refuse a touch, without touching any device the owner uses. The
//   authenticator lives only as long as this process's DevTools session, which
//   is why this process holds the window rather than a script per step.
// - **Steps from outside.** Each `DIR/cmd/NAME.mjs` dropped in is imported and
//   its default export called with `{ page, cdp, ctx, events, log }`. What it
//   returns lands in `DIR/cmd/NAME.out.json` (or `.err.txt`). A step can
//   switch the authenticator to refuse (`cdp.send('WebAuthn.setUserVerified',
//   …)`) and back, or read and write the page's storage.
// - **What happened, with times.** DIR/events.jsonl gets every passkey
//   assertion and creation the authenticator answered and every page error, so
//   "no passkey touch" can be shown, not assumed.
//
// The credential's private half is never written out: a lost window means
// signing the profile in again, which is the owner's one step.

import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const dir = process.argv[2]
const url = process.argv[3] ?? 'https://app.canary.farcooler.com'
if (!dir) {
  console.error('usage: real-refusals-hold.mjs DIR [URL]')
  process.exit(2)
}
mkdirSync(join(dir, 'cmd'), { recursive: true })
const eventsFile = join(dir, 'events.jsonl')
const log = (kind, detail = {}) => {
  const line = JSON.stringify({ at: new Date().toISOString(), kind, ...detail })
  appendFileSync(eventsFile, line + '\n')
  console.log(line)
}
const events = []

const ctx = await chromium.launchPersistentContext(join(dir, 'profile'), {
  channel: 'chrome',
  headless: process.env.HOLD_HEADLESS === '1',
  viewport: null,
  args: ['--window-size=1100,860'],
})
const page = ctx.pages()[0] ?? (await ctx.newPage())
const cdp = await ctx.newCDPSession(page)
await cdp.send('WebAuthn.enable', { enableUI: false })
const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
  options: {
    protocol: 'ctap2',
    ctap2Version: 'ctap2_1',
    transport: 'internal',
    hasResidentKey: true,
    hasUserVerification: true,
    isUserVerified: true,
    hasPrf: true,
    automaticPresenceSimulation: true,
  },
})
for (const name of ['credentialAdded', 'credentialAsserted', 'credentialDeleted', 'credentialUpdated']) {
  cdp.on(`WebAuthn.${name}`, e => {
    const event = { kind: `passkey.${name}`, rpId: e.credential?.rpId, credential: e.credential?.credentialId?.slice(0, 12) }
    events.push({ at: Date.now(), ...event })
    log(event.kind, { rpId: event.rpId, credential: event.credential })
  })
}
page.on('pageerror', e => log('page.error', { message: String(e.message).slice(0, 300) }))
page.on('console', m => {
  if (m.type() === 'error' || m.type() === 'warning') log(`console.${m.type()}`, { text: m.text().slice(0, 300) })
})
// The owner's first click or key on each page load, so the owner's time is
// measured from when they start, not from when this window opened.
await page.exposeBinding('__holdInput', (_source, kind) => log('owner.input', { kind, url: page.url().split('?')[0] }))
await ctx.addInitScript(() => {
  for (const kind of ['pointerdown', 'keydown']) {
    addEventListener(kind, e => { if (e.isTrusted) globalThis.__holdInput?.(kind) }, { capture: true, once: true })
  }
})
log('hold.ready', { url, authenticator: authenticatorId })
await page.goto(url)

mkdirSync(join(dir, 'shots'), { recursive: true })
const state = { page, cdp, ctx, events, log, authenticatorId, dir, shots: join(dir, 'shots') }
let busy = false
setInterval(async () => {
  if (busy) return
  busy = true
  try {
    for (const name of readdirSync(join(dir, 'cmd')).filter(n => n.endsWith('.mjs') && !n.endsWith('.ran.mjs')).sort()) {
      const path = join(dir, 'cmd', name)
      const ran = path.replace(/\.mjs$/, '.ran.mjs')
      renameSync(path, ran)
      log('step.start', { name })
      try {
        const step = await import(pathToFileURL(ran).href + `?t=${Date.now()}`)
        const out = await step.default(state)
        writeFileSync(path.replace(/\.mjs$/, '.out.json'), JSON.stringify(out ?? null, null, 2))
        log('step.done', { name })
      } catch (error) {
        writeFileSync(path.replace(/\.mjs$/, '.err.txt'), String(error?.stack ?? error))
        log('step.failed', { name, error: String(error?.message ?? error).slice(0, 300) })
      }
    }
  } finally {
    busy = false
  }
}, 500)

ctx.on('close', () => {
  log('hold.closed')
  process.exit(0)
})
if (existsSync(join(dir, 'stop'))) process.exit(0)
