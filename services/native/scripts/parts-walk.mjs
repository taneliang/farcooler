#!/usr/bin/env node
// The native parts' check on one booted Android device (ov-2088), with a test
// build installed and the local test setup on :8787 (scripts/android-emulator.sh
// parts does both):
//
//   node scripts/parts-walk.mjs <out dir> phone|tablet
//
// tabs  the chat with the orchestrator over the system's tabs (src/wiring/shell.tsx,
//       ov-2243; it says what shows by src/test-setup/TabsCheck.tsx): words are
//       typed, the thread is scrolled, and the Board and back by the strip leaves
//       both exactly where they were, with the questions that the Board brings
//       under them. Turned and turned back, the chat is still the first one made,
//       with its words. On a tablet the bar is our own, at the side (ov-2120).
// slide the chat put away and brought back, by tap and by drag, at rest and while
//       the orchestrator writes (src/test-setup/SlideCheck.tsx, ov-2271). No row
//       of the conversation may be drawn as it moves. Its frames are reported and
//       judge nothing: an emulator draws them with a processor, and a computer in
//       CI has no display to be on time for. scripts/ios-frame judges an iPhone's.
// rows  the Board's 600 live rows, by our FlatList and by Compose's LazyColumn
//       (src/test-setup/Rows.tsx): scrolled hard while tickets change, each
//       keeps ov-1754's counts. Times are reported and judge nothing (ov-1773).
//       The swipes are in the list's own box, asked of the screen: with two
//       columns it is in the second (ov-2222).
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

/// What is wrong with how the chat slid, of each way's three moves (src/test-setup/slides.ts).
export function slideProblems(ways) {
  return Object.entries(ways).flatMap(([way, slid]) => {
    const least = Math.min(...slid.map(each => each.drawn))
    return least ? [`${way}: ${least} rows of the conversation drawn as it moved`] : []
  })
}
/// Each way's move with the shortest longest frame, in a few words.
export const slidesSaid = ways => Object.fromEntries(Object.entries(ways).map(([way, slid]) => {
  const { frames, missed, longestMs, hz } = slid.toSorted((a, b) => a.longestMs - b.longestMs)[0]
  return [way, `${frames} frames at ${hz}, ${missed} missed, longest ${longestMs.toFixed(1)} ms`]
}))

/// Every node of a `uiautomator dump`, its attributes and its box.
export function nodesOf(xml) {
  const plain = text => text.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  return [...xml.matchAll(/<node\s([^>]*)>/g)].flatMap(([, body]) => {
    const node = Object.fromEntries([...body.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], plain(m[2])]))
    const at = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(node.bounds ?? '')
    return at ? [{ id: node['resource-id'], text: node.text, app: node.package, focused: node.focused === 'true', box: at.slice(1).map(Number) }] : []
  })
}

/// What the chat shows: its box, what is typed, and each piece of text with where it is. Null while it isn't up.
export function paneOf(xml) {
  const nodes = nodesOf(xml).filter(({ box: [a, b, c, d] }) => c > a && d > b)
  const pane = nodes.find(node => node.id === 'chat')
  const box = nodes.find(node => node.id === 'pane-box')
  if (!pane || !box) return null
  const [x1, y1, x2, y2] = pane.box
  const within = ([a, b, c, d]) => a >= x1 && b >= y1 && c <= x2 && d <= y2
  const spots = nodes.filter(node => node.text && node !== box && within(node.box)).map(({ text, box }) => ({ text, box }))
  return { box: pane.box, typed: box.text, focused: box.focused, thread: nodes.find(node => node.id === 'pane-thread')?.box ?? null, spots, lines: spots.map(({ text, box }) => `${text} @ ${box}`) }
}

/// Whether two looks at the chat have the same lines in the same places: the same words in the same order, and no edge more
/// than one pixel off, as a place in points is rounded to pixels (ov-2176, ov-2192). Every comparison of place is this one.
export function samePlace(was, now) {
  return was.spots.length === now.spots.length && was.spots.every(({ text, box }, i) => {
    const to = now.spots[i]
    return text === to.text && box.every((edge, side) => Math.abs(to.box[side] - edge) <= 1)
  })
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
      if (started && now !== started) throw new Error(`${why}: the app stopped${now ? ' and was started again' : ''}`)
      if (Date.now() > end) throw new Error(`${why}: not on the screen in ${wait} s${last}`)
      await sleep(500)
    }
  }
  const picture = name => writeFileSync(join(out, `parts-${form}-${name}.png`), execFileSync('adb', ['exec-out', 'screencap -p'], { timeout: 30_000, maxBuffer: 1 << 26 }))
  const shot = name => { clear(); picture(name) }
  const open = (path, run = true) => { shell(`am force-stop ${pkg}`); shell(`am start -a android.intent.action.VIEW -d 'farcooler-spike-test://${path}${run ? '?run=1' : ''}' ${pkg}`) }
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
    const first = await want('the tabs never drew', 'parts: tabs', e => e.made === 1 && e.selected === 'Orchestrator', at)
    started = running()
    const start = await look('the chat', paneOf)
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
    const was = await look('the chat, scrolled', paneOf)
    if (was.typed !== 'half a thought') throw new Error(`typed, and the box says "${was.typed}", tapped at ${middle}${was.focused ? '' : '; it has no focus, so something over it may have had the tap'}`)
    if (samePlace(start, was)) throw new Error('the thread did not scroll, so keeping its place says nothing')
    shot('tabs')
    /// The same words, and unless the window turned, the same lines in the same places.
    const same = async (when, places) => {
      await sleep(settle)
      const now = await look(`${when}, the chat`, paneOf)
      if (now.typed !== was.typed) throw new Error(`${when}, the box says "${now.typed}"`)
      if (places && !samePlace(was, now)) throw new Error(`${when}, the thread moved:\n${was.lines.join('\n')}\nis now\n${now.lines.join('\n')}`)
    }
    const press = async (what, at, shown) => {
      const from = (await log('parts: tabs')).length
      tap(await look(what, at))
      return want(what, 'parts: tabs', shown, from)
    }
    const button = id => xml => { const box = nodesOf(xml).find(node => node.id === id && node.box[3] > node.box[1])?.box; return box && [(box[0] + box[2]) >> 1, (box[1] + box[3]) >> 1] }
    await press('Work', button('to-work'), e => e.selected !== 'Orchestrator')
    await press('the Board tab', xml => tabAt(xml, 'Board', first.board), e => e.selected === 'Board')
    await sleep(settle)
    shot('tabs-board')
    if (paneOf(dump())) throw new Error('the chat is still over the Board')
    await press('the strip', button('strip-chat'), e => e.selected === 'Orchestrator')
    await same('back from the Board', true)
    for (const side of [1, 0]) {
      turn(side)
      await sleep(settle * 2)
      await same(side ? 'on its side' : 'upright again', false)
      if (side) shot('tabs-landscape')
    }
    const last = (await log('parts: tabs')).slice(at).at(-1)
    if (last.made !== 1) throw new Error(`the chat was made ${last.made} times`)
    return { made: last.made, kept: was.lines.length }
  })

  for (const writing of [false, true]) {
    const name = writing ? 'slide-writing' : 'slide'
    await check(name, async () => {
      turn(0)
      const button = id => xml => { const box = nodesOf(xml).find(node => node.id === id && node.box[3] > node.box[1])?.box; return box && [(box[0] + box[2]) >> 1, (box[1] + box[3]) >> 1] }
      // Where to press, looked for once and at rest: uiautomator gives no screen that never comes to rest, as while words arrive.
      open('slide')
      const [awayX, awayY] = await look('the chat\'s button', button('to-work'))
      const [headX, headY] = await look('the chat\'s head', button('chat-title'))
      const [, , , foot] = (await look('the chat', paneOf)).box
      const slid = async (by, up, act) => {
        const from = (await log('parts: slide')).length
        act()
        return want(`the chat, ${up ? 'opened' : 'closed'} by ${by}`, 'parts: slide', e => e.by === by && e.up === up, from)
      }
      await slid('tap', false, () => tap([awayX, awayY]))
      const [stripX, stripY] = await look('the strip', button('strip-chat'))
      if (writing) {
        // Its conversation is there once it says that it writes.
        const from = (await log('parts: writing')).length
        open(name)
        await want('the orchestrator never wrote', 'parts: writing', () => true, from)
        await sleep(settle)
      } else await slid('tap', true, () => tap([stripX, stripY]))
      const ways = {}, half = Math.round(foot / 2)
      for (let i = 0; i < 3; i++) for (const [by, up, act] of [
        ['tap', false, () => tap([awayX, awayY])], ['tap', true, () => tap([stripX, stripY])],
        ['drag', false, () => shell(`input swipe ${headX} ${headY} ${headX} ${headY + half} 300`)], ['drag', true, () => shell(`input swipe ${stripX} ${stripY} ${stripX} ${stripY - half} 300`)],
      ]) {
        const { what: _, at: __, ...said } = await slid(by, up, act)
        ;(ways[`${up ? 'open' : 'close'} by ${by}`] ??= []).push(said)
        await sleep(settle)
      }
      results[name] = slidesSaid(ways)
      const problems = slideProblems(ways)
      if (problems.length) throw new Error(problems.join('; '))
      return results[name]
    })
  }

  for (const kit of ['list', 'native']) {
    await check(`rows-${kit}`, async () => {
      turn(0)
      // Looked for before anything on it changes: uiautomator gives no screen that never comes to rest.
      open(`rows-${kit}`, false)
      const [x1, y1, x2, y2] = await look('the list', xml => nodesOf(xml).find(node => node.id === 'rows-box' && node.box[2] > node.box[0] && node.box[3] > node.box[1])?.box)
      const at = (await log('parts: rows')).length
      open(`rows-${kit}`)
      const drew = await want('the rows never drew', 'parts: rows', e => e.kit === kit && e.changes >= 3, at)
      shell(`dumpsys gfxinfo ${pkg} reset`)
      const x = (x1 + x2) >> 1, y = part => Math.round(y1 + (y2 - y1) * part)
      for (let i = 0; i < 15; i++) shell(`input swipe ${x} ${y(0.75)} ${x} ${y(0.3)} 120`)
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
