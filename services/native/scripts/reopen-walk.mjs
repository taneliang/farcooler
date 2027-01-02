#!/usr/bin/env node
// Coming back to the app after iOS ended its connection (ov-2365), with no phone: what remote-walk.mjs runs (the
// component's real page in headless Chrome, the app's own native half, WebRTC, a real sshd and a real workday core),
// taken to the background past the connection's end and back. Each time it says how long the app took to live rows, and
// it fails if the line of screens/Connection.tsx shows on a connection that is back in time.
//
// - **The runner's end** is the real one, crates/rtc's `door`, which holds a session that lost its path.
// - **The background** is the whole of Chrome stopped (SIGSTOP), as iOS suspends the app with its WebView, for
//   `--away` seconds of real time and until the door has given the path up (about 30 s). The path itself is ended, as iOS
//   takes a suspended app's sockets. `--case gone` starts the door again meanwhile: the session is not there any more.
// - **The network** is `--rtt` ms there and back, on every call to the relay and on every packet of the session: the
//   page has only a TURN server, behind a proxy that holds each packet for half of it, and up to `--jitter` ms more. What the real relay itself takes
//   on a call isn't in this; the report (reports/ov-2365.md) has the real path's own times.
// - **In front** (`--case front`, ov-2382): the path ends while the app is looked at, as when the phone changes network.
//   **Short** is a few seconds away with the path ended, too short for the runner's end to have noticed.
// - **sshd** ends a client that answers nothing for 30 s, 6 times, as the owner's does (`--alive 30x6`).
// - **Live rows**: a question is asked at the runner while the app is away, and the time ends with it on the list.
//
//   node --import ./test/ts-resolve.mjs --experimental-transform-types scripts/reopen-walk.mjs <export dir> \
//     --cli farcooler --workday-runner web_workday_runner --turnsrv turnsrv --door door [--case held|gone|short|front] [--rtt 150] [--jitter 0] [--alive 30x6] [--away 40] [--out FILE] [--chrome PATH]
import { execFileSync, spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { startTurn } from '../../web/test/browser/rtc-stub.mjs'
import { nativeGlacier } from '../src/glacier.ts'
import { lineOn } from '../test/line.mjs'
import { sleep, startRemote, until } from './remote-rig.mjs'
import { makeScratch } from './workday.mjs'

const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const dir = process.argv[2]
const cli = flag('--cli') && resolve(flag('--cli')), workdayRunner = flag('--workday-runner') && resolve(flag('--workday-runner'))
const doorBinary = flag('--door') && resolve(flag('--door'))
const turnsrv = flag('--turnsrv') && resolve(flag('--turnsrv'))
if (!dir || !cli || !workdayRunner || !turnsrv || !doorBinary) { console.error('usage: reopen-walk.mjs <export dir> --cli farcooler --workday-runner BINARY --turnsrv BINARY --door BINARY [--case held|gone] [--rtt MS] [--away SECONDS] [--out FILE] [--chrome PATH]'); process.exit(2) }
const rtt = Number(flag('--rtt', 150)), awayMs = Number(flag('--away', 30)) * 1000, jitter = Number(flag('--jitter', 0)), alive = flag('--alive', '30x6'), out = flag('--out'), only = flag('--case')

const scratch = makeScratch('fc-ro-')
const stopping = []
const failures = []
const check = (what, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`)
  if (!ok) failures.push(what)
}
/// This walk's own Chrome, all its processes: found by the profile's folder, which is in this walk's scratch.
let chromes = []
const signal = name => { for (const pid of chromes) try { process.kill(pid, name) } catch { /* gone */ } }
const ours = () => {
  const parents = new Map(), found = new Set()
  for (const pid of readdirSync('/proc').filter(name => /^\d+$/.test(name))) {
    try {
      parents.set(pid, /\) \S (\d+)/.exec(readFileSync(`/proc/${pid}/stat`, 'utf8'))[1])
      if (readFileSync(`/proc/${pid}/cmdline`, 'utf8').includes(`--user-data-dir=${scratch}`)) found.add(pid)
    } catch { /* ended meanwhile */ }
  }
  for (let size = -1; size !== found.size;) { size = found.size; for (const [pid, parent] of parents) if (found.has(parent)) found.add(pid) }
  return [...found].map(Number)
}
let cleaned = null
const cleanUp = () => (cleaned ??= (async () => {
  signal('SIGCONT')
  for (const stop of stopping.reverse()) await stop().catch(() => {})
  rmSync(scratch, { recursive: true, force: true })
})())
for (const name of ['SIGTERM', 'SIGINT']) process.once(name, () => void cleanUp().then(() => process.exit(1)))
for (const event of ['uncaughtException', 'unhandledRejection']) process.once(event, e => { console.error(e); void cleanUp().then(() => process.exit(1)) })

/// `url`'s TURN server, `ms` further away each way. `cut` ends every path there is through it, and not those made after:
/// iOS takes a suspended app's sockets away, where a stopped Chrome would find its own as it left them.
async function farFrom(url, ms) {
  const [, host, port] = /^turn:(.+):(\d+)\?/.exec(url)
  const near = createSocket('udp4'), ends = new Map()
  /// Each way its own, and in order: a slow packet holds those behind it, as a queue does.
  const way = () => { let last = 0; return run => { last = Math.max(last, performance.now() + ms + Math.random() * jitter / 2); setTimeout(run, last - performance.now()) } }
  near.on('message', (data, from) => {
    const name = `${from.address}:${from.port}`
    let end = ends.get(name)
    if (!end) {
      ends.set(name, end = createSocket('udp4'))
      end.out = way()
      const inward = way()
      end.on('message', back => inward(() => end.cut || near.send(back, from.port, from.address)))
    }
    end.out(() => end.cut || end.send(data, Number(port), host))
  })
  near.bind(0, '127.0.0.1')
  await once(near, 'listening')
  return { url: `turn:127.0.0.1:${near.address().port}?transport=udp`, cut() { for (const end of ends.values()) end.cut = true } }
}

const report = { rtt, jitter, awayMs, alive, returns: [] }
try {
  const app = { away: false, back: new Set(), gone: new Set() }
  const presence = {
    away: () => app.away,
    onBack(listener) { app.back.add(listener); return () => app.back.delete(listener) },
    onAway(listener) { app.gone.add(listener); return () => app.gone.delete(listener) },
  }
  const turn = await startTurn(turnsrv)
  stopping.push(() => turn.stop())
  const far = await farFrom(turn.urls.udp, rtt / 2)
  /// The runner's own end, and how often it has said that it holds a session, and that one has its path again.
  const ends = { child: null, held: 0, again: 0, start: null, async stop() { const gone = once(this.child, 'exit'); this.child.kill('SIGKILL'); await gone } }
  stopping.push(() => ends.stop())
  const door = (url, port, reach) => (ends.start = async () => {
    const online = new Promise(done => reach.online.push(done))
    const child = ends.child = spawn(doorBinary, [url, String(port)], { stdio: ['pipe', 'ignore', 'pipe'] })
    createInterface({ input: child.stderr }).on('line', line => {
      if (line.includes('holding it for the page to move it')) ends.held++
      if (line.includes('a held web session has a path again')) ends.again++
    })
    child.stdin.end(`${reach.token}\n`)
    await online
  })()
  const rig = await startRemote({
    dir, cli, workdayRunner, platform: 'ios', chrome: flag('--chrome', process.env.CHROME ?? 'google-chrome'), scratch, stopping, check,
    latency: () => rtt + Math.random() * jitter, alive, rtcWith: { ice: { browser: () => [far.url], runner: () => [turn.urls.udp] } }, presence, door,
    // Only by the TURN server, as a phone that no direct path reaches: else the page would find a path with no delay.
    before: view => view.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
      const Real = window.RTCPeerConnection
      window.RTCPeerConnection = class extends Real {
        constructor(config) { super({ ...config, iceTransportPolicy: 'relay' }) }
        setConfiguration(config) { super.setConfiguration({ ...config, iceTransportPolicy: 'relay' }) }
      }
    }` }),
  })
  const { workspace, rtc, touches, notes, view } = rig
  const first = performance.now()
  const source = rig.start(true)
  const glacier = nativeGlacier(source.transport)
  stopping.push(async () => { source.dispose(); glacier.dispose() })
  glacier.sync.want({ kind: 'needs' })
  const state = () => glacier.store.read()
  const live = () => source.status.state === 'live' && state().topics.needs?.status === 'live'
  await until('the first connection', live, 45_000).catch(e => { throw new Error(`${e.message}; ${JSON.stringify({ status: source.status, notes, errors: view.errors })}`) })
  report.firstMs = Math.round(performance.now() - first)
  await until('the session key', () => rig.phone.session('r1'), 15_000)
  // What follows a first connection, done: a phone is looked at for longer than this.
  await sleep(3000)
  chromes = ours()
  check('this walk\'s Chrome was found', chromes.length > 2, `${chromes.length} processes`)

  // The line as the screen draws it, on every status and every 20 ms.
  const draw = lineOn()
  let began = 0, said = [], signs = [], steps = [], calls = 0, again = 0
  const look = () => {
    const line = draw(source.status, state().topics.needs), at = Math.round(performance.now() - began)
    if (line && said.at(-1)?.line !== line) said.push({ at, line })
    if (draw.sign?.() && !signs.length) signs.push(at)
    // The calls to the relay as they are made, and the runner's end finding the new path.
    for (const route of rig.asked.slice(calls)) steps.push(`${at} ${route}`)
    calls = rig.asked.length
    if (ends.again > again) steps.push(`${at} the path is back`)
    again = ends.again
  }
  source.onStatus(look)
  const looking = setInterval(look, 20)
  stopping.push(async () => clearInterval(looking))

  /// The runner's own CLI, which answers in a second: one that doesn't is said, not waited for.
  const ask = (...args) => execFileSync(cli, args, { env: rig.env, encoding: 'utf8', timeout: 30_000 })
  const title = n => `Asked while away ${n}?`
  let asked = 0
  const reopen = async (what, held) => {
    const was = { link: source.link, touches: touches.length, restarts: rtc.seen.restarts, offers: rtc.seen.offers, held: ends.held }, heardFrom = notes.length
    app.away = true
    for (const listener of [...app.gone]) listener()
    const left = Date.now()
    signal('SIGSTOP')
    far.cut()
    await sleep(1000)
    const n = ++asked
    const { key } = JSON.parse(ask('--json', 'task', 'create', '--title', title(n), '--workspace', workspace.id))
    ask('task', 'ask', key, '--body', title(n), '--option', 'Yes', '--option', 'No')
    await until('the runner giving the path up', () => ends.held > was.held, 90_000)
    if (!held) { await ends.stop(); await ends.start() }
    await sleep(Math.max(0, awayMs - (Date.now() - left)))
    began = performance.now()
    said = []
    signs = []
    steps = []
    signal('SIGCONT')
    app.away = false
    for (const listener of [...app.back]) listener(Date.now() - left)
    look()
    let liveMs = null
    const unhear = source.onStatus(() => { if (source.status.state === 'live' && source.link !== null) liveMs = Math.round(performance.now() - began) })
    await until(`rows after ${what}`, () => live() && [...state().server.need.byId.values()].some(need => need.title.includes(title(n))), 60_000)
      .catch(e => { throw new Error(`${e.message}; ${JSON.stringify({ status: source.status, seen: rtc.seen, notes: notes.slice(heardFrom) })}`) })
    const rowsMs = Math.round(performance.now() - began)
    await sleep(500)
    unhear()
    const one = { what, liveMs, rowsMs, moved: source.link === was.link, restarts: rtc.seen.restarts - was.restarts, offers: rtc.seen.offers - was.offers, sign: signs[0] ?? null, said, steps, notes: notes.slice(heardFrom) }
    report.returns.push(one)
    check(`${what}: rows are live again within ten seconds`, rowsMs < 10_000, `${rowsMs} ms, connected at ${liveMs} ms, ${one.moved ? 'the same session' : 'a new session'}`)
    check(`${what}: the line never showed`, !said.length, JSON.stringify(said))
    check(`${what}: the quiet mark was there at once`, signs[0] !== undefined && signs[0] < 100, `${signs[0]} ms`)
    check(`${what}: nothing prompted`, touches.length === was.touches)
    return one
  }
  /// The session the app has goes on through `lose`, and no other is dialed, let alone signed in to.
  const kept = async (what, lose) => {
    const was = { link: source.link, offers: rtc.seen.offers, restarts: rtc.seen.restarts }, heardFrom = notes.length
    const n = ++asked
    await lose()
    began = performance.now()
    said = []
    const { key } = JSON.parse(ask('--json', 'task', 'create', '--title', title(n), '--workspace', workspace.id))
    ask('task', 'ask', key, '--body', title(n), '--option', 'Yes', '--option', 'No')
    await until(`rows after ${what}`, () => live() && [...state().server.need.byId.values()].some(need => need.title.includes(title(n))), 60_000)
    const rowsMs = Math.round(performance.now() - began)
    // A dial left over from it would still be on its way.
    await sleep(8000)
    const one = { what, rowsMs, moved: source.link === was.link, offers: rtc.seen.offers - was.offers, restarts: rtc.seen.restarts - was.restarts, said, notes: notes.slice(heardFrom) }
    report.returns.push(one)
    check(`${what}: the same session goes on`, one.moved && source.status.state === 'live', `rows after ${rowsMs} ms; ${JSON.stringify(one.notes)}`)
    check(`${what}: it was moved, and no other was dialed`, one.restarts >= 1 && one.offers === one.restarts, `${one.restarts} moves, ${one.offers} offers`)
  }
  if (!only || only === 'short') await kept('12 s away, and the path gone', async () => {
    app.away = true
    for (const listener of [...app.gone]) listener()
    signal('SIGSTOP')
    far.cut()
    await sleep(12_000)
    signal('SIGCONT')
    app.away = false
    for (const listener of [...app.back]) listener(12_000)
  })
  if (!only || only === 'front') await kept('a change of network in front', async () => far.cut())
  if (!only || only === 'held') {
    const moved = await reopen('a session the runner holds', true)
    check('it was moved, not made again', moved.moved && moved.restarts === 1)
    check('no other was dialed beside it', moved.offers === moved.restarts, `${moved.offers} offers`)
  }
  if (!only || only === 'gone') {
    const anew = await reopen('a session the runner let go', false)
    check('it was made again', !anew.moved)
  }

  // While the app is in front, a loss is said, three seconds in.
  said = []
  began = performance.now()
  await ends.stop()
  await until('a real loss', () => source.status.state !== 'live', 20_000)
  check('a real loss in front is a loss', source.status.why === 'lost', JSON.stringify(source.status))
  began = performance.now()
  await until('the line', () => said.length, 10_000)
  await ends.start()
  await until('back from it', live, 30_000)
  report.front = { said }
  check('no page errors', view.errors.length === 0, view.errors.slice(0, 3).join('; '))
  console.log(JSON.stringify(report, null, 2))
  if (out) writeFileSync(out, `${JSON.stringify({ ...report, failures }, null, 2)}\n`)
} catch (e) {
  failures.push(String(e?.stack ?? e))
  console.error(e)
} finally {
  await cleanUp()
}
if (failures.length) {
  console.error(`${failures.length} failed`)
  process.exit(1)
}
console.log('walked')
process.exit(0)
