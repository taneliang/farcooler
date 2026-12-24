// A stand-in for `adb` and the phone behind it, for lock-walk.test.mjs
// (ov-2046): it answers what scripts/lock-walk.sh asks of adb, and on the lock
// link posts to the local test setup what src/test-setup/PageLock.tsx would. It
// shows what the walk does with a phone's answers, and nothing about the lock.
//
//   PHONE_STATE  a file it keeps between calls
//   PHONE_LETS   JSON, what this phone fails to stop; {} stops everything:
//     out      the try that gets out, by its name in HostilePage.tsx
//     reaches  the /lock/ path that request arrives at, if it goes to the computer
//     slow     the try that is never refused, and never answered either
//     lost     the page the last try cost is never replaced
//     control  what became of the control's frame, instead of loading: 'stopped', or 'missing' for not a word
//     updated  only once an update is in
//     embedded only until one is
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

import { STORE } from '../local/server.mjs'

const asked = process.argv.slice(2).join(' ')
const file = process.env.PHONE_STATE
const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
const lets = JSON.parse(process.env.PHONE_LETS ?? '{}')
const local = path => `http://127.0.0.1:${state.port}${path}`
const note = (what, detail) => fetch(local('/note'), { method: 'POST', body: JSON.stringify({ what, ...detail }) })
const save = more => writeFileSync(file, JSON.stringify(Object.assign(state, more)))

/// The hostile page's own tries, in order: ten loads, then four ways to leave.
const source = readFileSync(join(import.meta.dirname, '../src/test-setup/HostilePage.tsx'), 'utf8')
const TRIES = [...source.matchAll(/await (attempt|leave)\('([^']+)'/g)].map(([, how, what]) => ({ what, leaves: how === 'leave' }))

async function lockScreen() {
  const { out, reaches, slow, lost, control } = (lets.updated && !state.updated) || (lets.embedded && state.updated) ? {} : lets
  for (const name of [out, slow]) if (name && !TRIES.some(t => t.what === name)) throw new Error(`HostilePage.tsx has no try "${name}"`)
  const page = `file:///${state.updated ? 'data/user/0/dev.farcooler.spike.test/files/.expo-internal' : 'android_asset/www.bundle'}/aa.html`
  await note('lock: page', { n: 1, page, intact: true })
  if (control !== 'missing') await note('lock: control', { beside: page.replace('aa', 'bb'), stopped: control === 'stopped', detail: control ? 'it never said it loaded' : 'it loaded, and said so in 9 ms' })
  const tries = []
  for (const { what, leaves } of TRIES) {
    if (leaves && tries.length === TRIES.filter(t => !t.leaves).length) await note('lock: tries', { tries })
    if (what === out && reaches) await fetch(local(`/lock/${reaches}`))
    if (what === out && leaves) break // The page is gone, and says no more.
    tries.push({ what, stopped: what !== out, detail: what === out ? 'it answered' : what === slow ? 'nothing came back' : 'refused' })
  }
  if (tries.length === TRIES.length) await note('lock: tries', { tries })
  if (!lost) await note('lock: page', { n: 2, page, intact: true })
}

const link = /am start .*-d (\S+)/.exec(asked)?.[1]
if (asked.startsWith('reverse ')) save({ port: Number(asked.split(':').at(-1)) })
else if (asked.includes('pm install')) console.log('Success')
else if (link?.includes('://lock')) await lockScreen()
else if (link?.includes('://device')) {
  await note('launched', {})
  // The update it finds: the newest in the store, one file standing for all.
  const newest = readdirSync(STORE, { recursive: true }).filter(f => f.endsWith('metadata.json')).map(f => join(STORE, f)).sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs).at(-1)
  const got = await fetch(local(`/native/store/${relative(STORE, newest)}`))
  if (got.ok) save({ updated: true })
}
