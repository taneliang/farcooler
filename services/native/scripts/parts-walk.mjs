#!/usr/bin/env node
// The native parts' check on one booted Android device (ov-2088), with a test
// build installed and the local test setup on :8787 (scripts/android-emulator.sh
// parts does both):
//
//   node scripts/parts-walk.mjs <out dir> phone|tablet
//
// tabs  the system's tab bar around the app's own orchestrator
//       (src/test-setup/TabFrame.tsx): words are typed, the thread is scrolled,
//       and another tab and back leaves both exactly where they were. Turned
//       and turned back, the pane is still the first one made, with its words.
// rows  the Board's 600 live rows, by our FlatList and by Compose's LazyColumn
//       (src/test-setup/Rows.tsx): scrolled hard while tickets change, each
//       keeps ov-1754's counts. Times are reported and judge nothing (ov-1773).
//
// Each wait is on the app's own log lines. What it found goes to
// <out dir>/parts-<form>.json; every check is tried, then it fails if one did.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

/// services/web/test/browser/budget.json's `domRowsMax` for a Board however long, and one row for one ticket.
export const MOST_ROWS = 120
export const TICKETS = 600
/// How far down the board the scrolling has to have got for the counts to mean anything.
export const DEEP = 100

/// What is wrong with what a list said of itself (src/test-setup/rows-board.ts).
export function rowProblems(said) {
  const out = []
  if (said.tickets !== TICKETS) out.push(`${said.tickets} tickets, not ${TICKETS}`)
  if (said.deepest < DEEP) out.push(`scrolled only to ticket ${said.deepest}`)
  if (said.mostMounted > MOST_ROWS) out.push(`${said.mostMounted} rows at once, more than ${MOST_ROWS}`)
  if (said.changes < 3) out.push(`only ${said.changes} changes counted`)
  if (said.mostDrawn !== 1 || said.leastDrawn !== 1) out.push(`one ticket's change drew ${said.leastDrawn} to ${said.mostDrawn} rows`)
  return out
}

/// Every node of a `uiautomator dump`, its attributes and its box.
export function nodesOf(xml) {
  const plain = text => text.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  return [...xml.matchAll(/<node\s([^>]*)>/g)].flatMap(([, body]) => {
    const node = Object.fromEntries([...body.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], plain(m[2])]))
    const at = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(node.bounds ?? '')
    return at ? [{ id: node['resource-id'], text: node.text, box: at.slice(1).map(Number) }] : []
  })
}

/// What the pane shows: its box, what is typed, and each piece of text with where it is. Null while there is no pane.
export function paneOf(xml) {
  const nodes = nodesOf(xml).filter(({ box: [a, b, c, d] }) => c > a && d > b)
  const pane = nodes.find(node => node.id === 'g-pane')
  const box = nodes.find(node => node.id === 'pane-box')
  if (!pane || !box) return null
  const [x1, y1, x2, y2] = pane.box
  const within = ([a, b, c, d]) => a >= x1 && b >= y1 && c <= x2 && d <= y2
  return { box: pane.box, typed: box.text, lines: nodes.filter(node => node.text && node !== box && within(node.box)).map(node => `${node.text} @ ${node.box}`) }
}

/// The middle of the lowest thing on the screen that says `text`: the bar's own label, under any page that says it too.
export function lowest(xml, text) {
  const found = nodesOf(xml).filter(node => node.text === text && node.box[3] > node.box[1]).sort((a, b) => b.box[3] - a.box[3])[0]
  return found ? [(found.box[0] + found.box[2]) >> 1, (found.box[1] + found.box[3]) >> 1] : null
}

/// Android's own count of late frames, from `dumpsys gfxinfo`.
export function framesOf(text) {
  const n = re => { const m = re.exec(text); return m ? Number(m[1]) : null }
  return { frames: n(/Total frames rendered: (\d+)/), jankyPercent: n(/Janky frames: \d+ \(([\d.]+)%\)/), p90Ms: n(/90th percentile: (\d+)ms/), p99Ms: n(/99th percentile: (\d+)ms/) }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.argv[2], process.argv[3])

async function main(out, form) {
  if (!out || !['phone', 'tablet'].includes(form)) { console.error('usage: parts-walk.mjs <out dir> phone|tablet'); process.exit(2) }
  mkdirSync(out, { recursive: true })
  const here = resolve(import.meta.dirname)
  const pkg = 'dev.farcooler.spike.test'
  const local = `http://127.0.0.1:${process.env.LOCAL_PORT ?? 8787}`
  const wait = Number(process.env.PARTS_WAIT ?? 120), settle = Number(process.env.PARTS_SETTLE ?? 1500)
  const adb = (...args) => execFileSync('adb', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 1 << 26 })
  const shell = line => adb('shell', line)
  // Android's "isn't responding" about anything but the app is answered, as in the other walks (android-dialogs.sh).
  const clear = () => execFileSync('bash', ['-c', '. "$0/android-dialogs.sh"; clear_dialogs "$1"', here, pkg], { stdio: ['ignore', 'ignore', 'inherit'] })
  const log = async what => (await (await fetch(`${local}/log`)).json()).filter(entry => entry.what === what)
  /// The newest line of `what` that passes `test`, among those after the first `after`.
  const want = async (why, what, test, after = 0) => {
    const end = Date.now() + wait * 1000
    for (;;) {
      const found = (await log(what)).slice(after).filter(test).at(-1)
      if (found) return found
      if (Date.now() > end) throw new Error(`${why}: no such '${what}' in ${wait} s; the last was ${JSON.stringify((await log(what)).at(-1))}`)
      await sleep(500)
    }
  }
  const dump = () => {
    clear()
    shell('rm -f /sdcard/fc-ui.xml; uiautomator dump /sdcard/fc-ui.xml')
    return adb('exec-out', 'cat /sdcard/fc-ui.xml')
  }
  /// What `read` makes of the screen, once it makes something: a dump fails while something moves.
  const look = async (why, read) => {
    const end = Date.now() + wait * 1000
    for (;;) {
      try { const found = read(dump()); if (found) return found } catch { /* moving */ }
      if (Date.now() > end) throw new Error(`${why}: not on the screen in ${wait} s`)
      await sleep(500)
    }
  }
  const shot = name => {
    clear()
    writeFileSync(join(out, `parts-${form}-${name}.png`), execFileSync('adb', ['exec-out', 'screencap -p'], { timeout: 30_000, maxBuffer: 1 << 26 }))
  }
  const open = path => { shell(`am force-stop ${pkg}`); shell(`am start -a android.intent.action.VIEW -d 'farcooler-spike-test://${path}?run=1' ${pkg}`) }
  const tap = ([x, y]) => shell(`input tap ${x} ${y}`)
  const turn = side => { shell('settings put system accelerometer_rotation 0'); shell(`settings put system user_rotation ${side}`) }

  const results = {}, failures = []
  const check = async (name, run) => {
    try { results[name] = await run() } catch (e) {
      failures.push(`${name}: ${e.message}`)
      try { shot(`${name}-failed`) } catch { /* the walk's own failure says more */ }
    }
  }

  await check('tabs', async () => {
    turn(0)
    const at = (await log('parts: tabs')).length
    open('tabs')
    const first = await want('the tabs never drew', 'parts: tabs', e => e.made === 1 && (e.docked || e.room), at)
    const docked = first.docked
    if (docked !== (form === 'tablet')) throw new Error(`${form}, and the pane is ${docked ? '' : 'not '}docked`)
    const start = await look('the pane', paneOf)
    tap(await look('the message box', xml => { const box = nodesOf(xml).find(node => node.id === 'pane-box'); return box && [(box.box[0] + box.box[2]) >> 1, (box.box[1] + box.box[3]) >> 1] }))
    await sleep(settle)
    shell('input text half%sa%sthought')
    if (/mInputShown=true|mIsInputViewShown=true/.test(shell('dumpsys input_method'))) shell('input keyevent KEYCODE_BACK')
    await sleep(settle)
    const [x1, y1, x2, y2] = start.box, x = (x1 + x2) >> 1, y = part => Math.round(y1 + (y2 - y1) * part)
    for (let i = 0; i < 3; i++) shell(`input swipe ${x} ${y(0.3)} ${x} ${y(0.65)} 600`)
    await sleep(settle)
    const was = await look('the pane, scrolled', paneOf)
    if (was.typed !== 'half a thought') throw new Error(`typed, and the box says "${was.typed}"`)
    if (was.lines.join() === start.lines.join()) throw new Error('the thread did not scroll, so keeping its place says nothing')
    shot('tabs')
    /// The same words, and unless the window turned, the same lines in the same places.
    const same = async (when, places) => {
      await sleep(settle)
      const now = await look(`${when}, the pane`, paneOf)
      if (now.typed !== was.typed) throw new Error(`${when}, the box says "${now.typed}"`)
      if (places && now.lines.join('\n') !== was.lines.join('\n')) throw new Error(`${when}, the thread moved:\n${was.lines.join('\n')}\nis now\n${now.lines.join('\n')}`)
    }
    const go = async (label, name) => {
      const from = (await log('parts: tabs')).length
      tap(await look(`the ${label} tab`, xml => lowest(xml, label)))
      return want(`the ${label} tab`, 'parts: tabs', e => e.selected === name, from)
    }
    await go(first.board, 'Board')
    await sleep(settle)
    shot('tabs-board')
    if (!docked) {
      if (paneOf(dump())) throw new Error('the pane is still over the Board')
      await go(first.home, 'Orchestrator')
    }
    await same('back from the Board', true)
    for (const side of [1, 0]) {
      turn(side)
      await sleep(settle * 2)
      await same(side ? 'on its side' : 'upright again', false)
      if (side) shot('tabs-landscape')
    }
    const last = (await log('parts: tabs')).slice(at).at(-1)
    if (last.made !== 1) throw new Error(`the pane was made ${last.made} times`)
    return { made: last.made, kept: was.lines.length, room: first.room }
  })

  for (const kit of ['list', 'native']) {
    await check(`rows-${kit}`, async () => {
      turn(0)
      const at = (await log('parts: rows')).length
      open(`rows-${kit}`)
      const drew = await want('the rows never drew', 'parts: rows', e => e.kit === kit && e.changes >= 3, at)
      shell(`dumpsys gfxinfo ${pkg} reset`)
      const [w, h] = /(\d+)x(\d+)/.exec(shell('wm size')).slice(1).map(Number)
      // Left of the middle: on a tablet the orchestrator is docked at the right.
      for (let i = 0; i < 15; i++) shell(`input swipe ${Math.round(w * 0.35)} ${Math.round(h * 0.75)} ${Math.round(w * 0.35)} ${Math.round(h * 0.3)} 120`)
      const scrolled = (await log('parts: rows')).at(-1)
      const frames = framesOf(shell(`dumpsys gfxinfo ${pkg}`))
      const { what: _, at: __, ...said } = await want('no change was counted after scrolling', 'parts: rows', e => e.kit === kit && e.changes >= scrolled.changes + 3, at)
      shot(`rows-${kit}`)
      const problems = rowProblems(said)
      results[`rows-${kit}`] = { ...said, ...frames, firstRowMs: drew.firstRowMs }
      if (problems.length) throw new Error(`${problems.join('; ')}: ${JSON.stringify(said)}`)
      return results[`rows-${kit}`]
    })
  }
  turn(0)
  writeFileSync(join(out, `parts-${form}.json`), JSON.stringify({ results, failures }, null, 2))
  for (const [name, result] of Object.entries(results)) console.log(`${name}: ${JSON.stringify(result)}`)
  for (const failure of failures) console.error(`failed: ${failure}`)
  if (failures.length) process.exit(1)
}
