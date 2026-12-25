#!/usr/bin/env node
// The native parts' check on one booted Android device (ov-2088), with a test
// build installed and the local test setup on :8787 (scripts/android-emulator.sh
// parts does both):
//
//   node scripts/parts-walk.mjs <out dir> phone|tablet
//
// tabs  the system's tab bar around the app's own orchestrator
//       (src/wiring/tabs.tsx, ov-2091; it says where it is by
//       src/test-setup/TabsCheck.tsx): words are typed, the thread is scrolled,
//       and another tab and back leaves both exactly where they were, with the
//       questions that the Board brings, or draws another way, under them. Turned
//       and turned back, the pane is still the first one made, with its words.
//       Where the pane is docked the bar is our own, at the side (ov-2120).
// rows  the Board's 600 live rows, by our FlatList and by Compose's LazyColumn
//       (src/test-setup/Rows.tsx): scrolled hard while tickets change, each
//       keeps ov-1754's counts. Times are reported and judge nothing (ov-1773).
//
// Each wait is on the app's own log lines. What it found goes to
// <out dir>/parts-<form>.json; every check is tried, then it fails if one did.
// One that fails says what stopped the app, if anything did, and which window
// and words were on the screen, with a picture of it and all of its views in
// parts-<form>-<check>-failed.png and .xml (ov-2120).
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
    return at ? [{ id: node['resource-id'], text: node.text, app: node.package, focused: node.focused === 'true', box: at.slice(1).map(Number) }] : []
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
  const spots = nodes.filter(node => node.text && node !== box && within(node.box)).map(({ text, box }) => ({ text, box }))
  return { box: pane.box, typed: box.text, focused: box.focused, thread: nodes.find(node => node.id === 'pane-thread')?.box ?? null, spots, lines: spots.map(({ text, box }) => `${text} @ ${box}`) }
}

/// Whether two looks at the pane have the same lines in the same places. The thread may be one pixel off, as a place in points
/// is rounded to pixels (ov-2176): every line of it by the same one, but for an edge that the thread's own box cuts.
export function samePlace(was, now) {
  if (was.lines.join('\n') === now.lines.join('\n')) return true
  const { thread } = was
  if (!thread || `${thread}` !== `${now.thread}` || was.spots.length !== now.spots.length) return false
  const moves = new Set()
  for (const [i, { text, box }] of was.spots.entries()) {
    const to = now.spots[i]
    if (text !== to.text || box[0] !== to.box[0] || box[2] !== to.box[2]) return false
    const inThread = box[1] >= thread[1] && box[3] <= thread[3]
    for (const edge of [1, 3]) {
      if (!inThread && box[edge] !== to.box[edge]) return false
      if (inThread && !(box[edge] === thread[edge] && to.box[edge] === thread[edge])) moves.add(to.box[edge] - box[edge])
    }
  }
  return moves.size === 1 && Math.abs([...moves][0]) <= 1
}

/// The middle of the lowest thing on the screen that says `text`: the bar's own label, under any page that says it too.
export function lowest(xml, text) {
  const found = nodesOf(xml).filter(node => node.text === text && node.box[3] > node.box[1]).sort((a, b) => b.box[3] - a.box[3])[0]
  return found ? [(found.box[0] + found.box[2]) >> 1, (found.box[1] + found.box[3]) >> 1] : null
}

/// Where to tap for a tab: our own bar's by its name, or the system's, which gives its tabs none, by the label.
export function tabAt(xml, name, label) {
  const ours = nodesOf(xml).find(node => node.id === `nav-${name}` && node.box[3] > node.box[1])
  return ours ? [(ours.box[0] + ours.box[2]) >> 1, (ours.box[1] + ours.box[3]) >> 1] : lowest(xml, label)
}

/// The words on the screen, and whose they are.
export function wordsOf(xml) {
  const nodes = nodesOf(xml)
  const words = nodes.filter(node => node.text).map(node => node.text.replace(/\s+/g, ' ').slice(0, 60))
  return `${[...new Set(nodes.map(node => node.app).filter(Boolean))].join(', ') || 'no app'}: ${words.slice(0, 40).join(' | ') || 'no words'}${words.length > 40 ? ` and ${words.length - 40} more` : ''}`
}

/// What stopped `pkg`, from `logcat -b crash -v raw`: its last crash's error and where that was, or null when it had none.
export function crashOf(log, pkg) {
  const last = log.split(/(?=^FATAL EXCEPTION|^\*\*\* \*\*\*)/m).filter(crash => crash.includes(`Process: ${pkg},`) || crash.includes(`>>> ${pkg} <<<`)).at(-1)
  if (!last) return null
  const lines = last.split('\n').map(line => line.trim()).filter(Boolean)
  const process = lines.findIndex(line => line.startsWith('Process: '))
  if (process < 0) return lines.filter(line => /^(signal |Abort message)/.test(line)).join(', ') || lines.slice(0, 3).join(', ')
  return [lines[process + 1], ...lines.filter(line => line.startsWith('at ')).slice(0, 3)].filter(Boolean).join(' ')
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
  // Asked again when it fails: adb holds this process up for seconds at a time, and the server ends a connection idle for five.
  const ask = async (tries = 3) => {
    try { return await (await fetch(`${local}/log`)).json() } catch (e) {
      if (tries <= 1) throw new Error(`the local test setup's log: ${e.message}`)
      await sleep(200)
      return ask(tries - 1)
    }
  }
  const log = async what => (await ask()).filter(entry => entry.what === what)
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
  const views = () => {
    const said = shell('rm -f /sdcard/fc-ui.xml; uiautomator dump /sdcard/fc-ui.xml 2>&1 || true').trim()
    const xml = adb('exec-out', 'cat /sdcard/fc-ui.xml 2>/dev/null || true')
    if (!xml.includes('<hierarchy')) throw new Error(`uiautomator had no screen to give: ${said}`)
    return xml
  }
  const dump = () => { clear(); return views() }
  /// The app's process. Another one, or none, and the app that was being looked at has stopped.
  const running = () => shell(`pidof ${pkg} || true`).trim()
  let started = null
  /// What `read` makes of the screen, once it makes something: a dump fails while something moves.
  const look = async (why, read) => {
    const end = Date.now() + wait * 1000
    for (;;) {
      let last = ''
      try { const found = read(dump()); if (found) return found } catch (e) { last = `, and the last look failed: ${e.message.split('\n')[0]}` }
      let now = started
      try { now = running() } catch { /* adb's own trouble says nothing of the app */ }
      if (now !== started) throw new Error(`${why}: the app stopped${now ? ' and was started again' : ''}`)
      if (Date.now() > end) throw new Error(`${why}: not on the screen in ${wait} s${last}`)
      await sleep(500)
    }
  }
  const picture = name => writeFileSync(join(out, `parts-${form}-${name}.png`), execFileSync('adb', ['exec-out', 'screencap -p'], { timeout: 30_000, maxBuffer: 1 << 26 }))
  const shot = name => { clear(); picture(name) }
  const open = path => { shell(`am force-stop ${pkg}`); shell(`am start -a android.intent.action.VIEW -d 'farcooler-spike-test://${path}?run=1' ${pkg}`) }
  const tap = ([x, y]) => shell(`input tap ${x} ${y}`)
  const turn = side => { shell('settings put system accelerometer_rotation 0'); shell(`settings put system user_rotation ${side}`) }

  const results = {}, failures = []
  const check = async (name, run) => {
    started = null
    try { adb('logcat', '-b', 'crash', '-c') } catch { /* an old crash is then still there to be read */ }
    try { results[name] = await run() } catch (e) {
      // Each by itself, and nothing on the screen touched first: whatever is there is what happened.
      const say = found => { try { return found() } catch (no) { return `not known: ${no.message.split('\n')[0]}` } }
      const crash = say(() => crashOf(adb('logcat', '-b', 'crash', '-d', '-v', 'raw'), pkg))
      const taken = say(() => { picture(`${name}-failed`); return `parts-${form}-${name}-failed.png` })
      const words = say(() => { const xml = views(); writeFileSync(join(out, `parts-${form}-${name}-failed.xml`), xml); return wordsOf(xml) })
      const front = say(() => shell('dumpsys window | grep -m1 mCurrentFocus || true').trim())
      const [headline, ...rest] = e.message.split('\n')
      failures.push([`${name}: ${headline}${crash ? `; the app's crash: ${crash}` : ''}`, ...rest, `  on the screen, ${words}`, `  in front, ${front}`, `  picture, ${taken}`].join('\n'))
    }
  }

  await check('tabs', async () => {
    turn(0)
    const at = (await log('parts: tabs')).length
    open('tabs')
    const first = await want('the tabs never drew', 'parts: tabs', e => e.made === 1 && (e.docked || e.room), at)
    started = running()
    const docked = first.docked
    if (docked !== (form === 'tablet')) throw new Error(`${form}, and the pane is ${docked ? '' : 'not '}docked`)
    const start = await look('the pane', paneOf)
    const middle = await look('the message box', xml => { const box = nodesOf(xml).find(node => node.id === 'pane-box'); return box && [(box.box[0] + box.box[2]) >> 1, (box.box[1] + box.box[3]) >> 1] })
    tap(middle)
    await sleep(settle)
    shell('input text half%sa%sthought')
    if (/mInputShown=true|mIsInputViewShown=true/.test(shell('dumpsys input_method'))) shell('input keyevent KEYCODE_BACK')
    await sleep(settle)
    const [x1, y1, x2, y2] = start.box, x = (x1 + x2) >> 1, y = part => Math.round(y1 + (y2 - y1) * part)
    const up = () => shell(`input swipe ${x} ${y(0.3)} ${x} ${y(0.65)} 600`)
    for (let i = 0; i < 3; i++) up()
    await sleep(settle)
    let was = await look('the pane, scrolled', paneOf)
    // On into the conversation. Docked, a question is a line beside Needs you and a card beside the Board, so one in view
    // would differ after the switch wherever the thread is (ov-2170). They stay under what is compared, and change there.
    const asks = () => was.lines.some(line => /^\S+ asks: /.test(line))
    for (let i = 0; i < 6 && asks(); i++) {
      up()
      await sleep(settle)
      was = await look('the pane, scrolled on', paneOf)
    }
    if (asks()) throw new Error(`nine swipes, and the thread still shows a question that the Board draws another way:\n${was.lines.join('\n')}`)
    if (was.typed !== 'half a thought') throw new Error(`typed, and the box says "${was.typed}", tapped at ${middle}${was.focused ? '' : '; it has no focus, so something over it may have had the tap'}`)
    if (was.lines.join() === start.lines.join()) throw new Error('the thread did not scroll, so keeping its place says nothing')
    shot('tabs')
    /// The same words, and unless the window turned, the same lines in the same places.
    const same = async (when, places) => {
      await sleep(settle)
      const now = await look(`${when}, the pane`, paneOf)
      if (now.typed !== was.typed) throw new Error(`${when}, the box says "${now.typed}"`)
      if (places && !samePlace(was, now)) throw new Error(`${when}, the thread moved:\n${was.lines.join('\n')}\nis now\n${now.lines.join('\n')}`)
    }
    const go = async (label, name) => {
      const from = (await log('parts: tabs')).length
      tap(await look(`the ${label} tab`, xml => tabAt(xml, name, label)))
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
