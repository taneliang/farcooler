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
//       of the conversation may be drawn as it moves, and by a tap it must move:
//       the phone's animations, which android-emulator.sh turns off, are on for
//       this check alone (ov-2327). With them off the app has the chat simply
//       there, as the person asked, which is 0 frames. How many frames were missed
//       is reported and judges nothing (FRAMES_SAY).
// paste  what another app copied (test/passkey-provider's CopyActivity) is pasted in the message box by the system's menu
//       (ov-2385), from a long press on the words' line and on the padding over it, empty and not. Words go in whole, with
//       the box as tall as they need and Send there. A picture waits beside the message, with nothing put into the words,
//       and one that can't be read is said.
// rows  the Board's 600 live rows, by our FlatList and by Compose's LazyColumn
//       (src/test-setup/Rows.tsx): scrolled hard while tickets change, each
//       keeps ov-1754's counts. Times are reported and judge nothing (ov-1773).
//       The swipes are in the list's own box, asked of the screen: with two
//       columns it is in the second (ov-2222).
//
// A check that the emulator loses, as when adb can't reach it, is tried once more
// from its start and named, in the log and in `lost`. Lost again it fails, and
// says that it was the emulator (ov-2327). A tap that did nothing is never that.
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

/// What the frames of a slide are worth here, said with them.
export const FRAMES_SAY = 'The slide\'s missed frames judge nothing: an emulator draws with the computer\'s processor, for no display. They can\'t show what a phone drops; only a phone can.'

/// What of the emulator's own stopped `error`, or null: adb didn't reach it, or had no answer. Never what the app did.
export function lostBy(error) {
  if (error?.code === 'ETIMEDOUT') return `no answer to "${[error.path, ...error.spawnargs ?? []].filter(Boolean).join(' ')}" in time`
  return /^(?:adb: |error: )?(device '[^'\n]*' not found|device offline|device still [a-z]+|no devices\/emulators found|closed)\s*$/m.exec(error?.stderr ?? '')?.[1] ?? null
}

/// What is wrong with how the chat slid, of each way's three moves (src/test-setup/slides.ts).
export function slideProblems(ways) {
  return Object.entries(ways).flatMap(([way, slid]) => {
    const least = Math.min(...slid.map(each => each.drawn))
    return [
      ...least ? [`${way}: ${least} rows of the conversation drawn as it moved`] : [],
      ...slid.some(each => !each.frames) ? [`${way}: it was there at once, with no frame of its way`] : [],
    ]
  })
}
/// Each way's move with the shortest longest frame, in a few words.
export const slidesSaid = ways => Object.fromEntries(Object.entries(ways).map(([way, slid]) => {
  const { frames, missed, longestMs, hz } = slid.toSorted((a, b) => a.longestMs - b.longestMs)[0]
  return [way, `${frames} frames at ${hz}, ${missed} missed, longest ${longestMs.toFixed(1)} ms`]
}))

/// Every node of a `uiautomator dump`, its attributes, its box and how deep it is.
export function nodesOf(xml) {
  const plain = text => text.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  let open = 0
  return [...xml.matchAll(/<node\s([^>]*)>|<\/node>/g)].flatMap(([, body]) => {
    if (body === undefined) { open--; return [] }
    const depth = open
    if (!body.endsWith('/')) open++
    const node = Object.fromEntries([...body.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], plain(m[2])]))
    const at = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(node.bounds ?? '')
    return at ? [{ id: node['resource-id'], text: node.text, desc: node['content-desc'] ?? '', app: node.package, focused: node.focused === 'true', depth, box: at.slice(1).map(Number) }] : []
  })
}

/// What the chat shows: its box, what is typed, and each piece of text with where it is. Null while it isn't up.
/// Only what is in the chat: a dump has the page behind it too, which is another one after the Board (ov-2327).
export function paneOf(xml) {
  const all = nodesOf(xml), at = all.findIndex(node => node.id === 'chat' && sized(node)), pane = all[at]
  if (!pane) return null
  const after = all.slice(at + 1), end = after.findIndex(node => node.depth <= pane.depth)
  const nodes = (end < 0 ? after : after.slice(0, end)).filter(sized)
  const box = nodes.find(node => node.id === 'pane-box')
  if (!box) return null
  const [x1, y1, x2, y2] = pane.box
  const within = ([a, b, c, d]) => a >= x1 && b >= y1 && c <= x2 && d <= y2
  const spots = nodes.filter(node => node.text && node !== box && within(node.box)).map(({ text, box }) => ({ text, box }))
  return { box: pane.box, typed: box.text, focused: box.focused, thread: nodes.find(node => node.id === 'pane-thread')?.box ?? null, spots, lines: spots.map(({ text, box }) => `${text} @ ${box}`) }
}

const sized = ({ box: [a, b, c, d] }) => c > a && d > b

/// Whether two looks at the chat have the same lines in the same places: the same words in the same order, and no edge more
/// than one pixel off, as a place in points is rounded to pixels (ov-2176, ov-2192). Every comparison of place is this one.
export function samePlace(was, now) {
  return was.spots.length === now.spots.length && was.spots.every(({ text, box }, i) => {
    const to = now.spots[i]
    return text === to.text && box.every((edge, side) => Math.abs(to.box[side] - edge) <= 1)
  })
}

/// The core's words for a file that couldn't be read (crates/client/src/glacier_thread.rs).
export const UNREAD = 'That file couldn’t be read, so it wasn’t attached.'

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

/// Where to press the strip, or null while there is none. It fails where the system's tab bar is over it: there the press is
/// the bar's, or Android's own Home button's, and the app is gone (ov-2327). `label` is a tab's. Our own bar is beside it.
export function stripAt(xml, label) {
  const nodes = nodesOf(xml).filter(sized), strip = nodes.find(node => node.id === 'strip-chat')
  if (!strip) return null
  const bar = nodes.some(node => node.id?.startsWith('nav-')) ? null : nodes.filter(node => node.text === label).sort((a, b) => b.box[3] - a.box[3])[0]
  if (bar && strip.box[3] > bar.box[1]) throw new Behind(`the strip is behind the tab bar: it ends at ${strip.box[3]}, and the bar's "${label}" starts at ${bar.box[1]}`)
  return [(strip.box[0] + strip.box[2]) >> 1, (strip.box[1] + strip.box[3]) >> 1]
}
export class Behind extends Error {}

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
  /// `all`: every window, as the system's Paste is in one of its own.
  const views = (all = false) => {
    const said = shell(`rm -f /sdcard/fc-ui.xml; uiautomator dump ${all ? '--windows ' : ''}/sdcard/fc-ui.xml 2>&1 || true`).trim()
    const xml = adb('exec-out', 'cat /sdcard/fc-ui.xml 2>/dev/null || true')
    if (!/<(hierarchy|displays)/.test(xml)) throw new Error(`uiautomator had no screen to give: ${said}`)
    return xml
  }
  const dump = all => { clear(); return views(all) }
  /// The app's process. Another one, or none, and the app that was being looked at has stopped.
  const running = () => shell(`pidof ${pkg} || true`).trim()
  let started = null
  /// What `read` makes of the screen, once it makes something: a dump fails while something moves.
  const look = async (why, read, { all = false, within = wait } = {}) => {
    const end = Date.now() + within * 1000
    for (;;) {
      let last = ''
      try { const found = read(dump(all)); if (found) return found } catch (e) { if (e instanceof Behind || lostBy(e)) throw e; last = `, and the last look failed: ${e.message.split('\n')[0]}` }
      let now = started
      try { now = running() } catch (e) { if (lostBy(e)) throw e }
      if (started && now !== started) throw new Error(`${why}: the app stopped${now ? ' and was started again' : ''}`)
      if (Date.now() > end) throw new Error(`${why}: not on the screen in ${within} s${last}`)
      await sleep(500)
    }
  }
  const picture = name => writeFileSync(join(out, `parts-${form}-${name}.png`), execFileSync('adb', ['exec-out', 'screencap -p'], { timeout: 30_000, maxBuffer: 1 << 26 }))
  const shot = name => { clear(); picture(name) }
  const open = (path, run = true) => { shell(`am force-stop ${pkg}`); shell(`am start -a android.intent.action.VIEW -d 'farcooler-spike-test://${path}${run ? '?run=1' : ''}' ${pkg}`) }
  const tap = ([x, y]) => shell(`input tap ${x} ${y}`)
  /// The phone's animations. The app looks as it starts, so before `open`.
  const motion = on => { for (const of of ['transition_animation_scale', 'animator_duration_scale']) shell(`settings put global ${of} ${on ? 1 : 0}`) }
  const turn = side => { shell('settings put system accelerometer_rotation 0'); shell(`settings put system user_rotation ${side}`) }

  const results = {}, failures = [], lost = []
  /// What the emulator lost is named, and is waited for a while, with its way to the log, which goes with it.
  const again = (name, by) => {
    lost.push(`${name}: ${by}`)
    console.log(`lost to the emulator, tried once more: ${name}: ${by}`)
    try {
      execFileSync('adb', ['wait-for-device'], { timeout: wait * 1000 })
      adb('reverse', 'tcp:8787', `tcp:${process.env.LOCAL_PORT ?? 8787}`)
    } catch { /* the next try says so */ }
  }
  const check = async (name, run, tries = 2) => {
    started = null
    try { adb('logcat', '-b', 'crash', '-c') } catch { /* an old crash is then still there to be read */ }
    try { results[name] = await run() } catch (e) {
      const by = lostBy(e)
      if (by && tries > 1) {
        again(name, by)
        return check(name, run, tries - 1)
      }
      if (by) {
        lost.push(`${name}: ${by}`)
        return void failures.push(`${name}: lost to the emulator twice, which says nothing of the app: ${by}`)
      }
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
    await press('the strip', xml => stripAt(xml, first.board), e => e.selected === 'Orchestrator')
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

  await check('paste', async () => {
    turn(0)
    open('tabs')
    const shown = xml => {
      const nodes = nodesOf(xml).filter(sized), box = nodes.find(node => node.id === 'pane-box'), field = nodes.find(node => node.id === 'pane-field')
      return box && field && { typed: box.text, box: box.box, field: field.box, send: nodes.find(node => node.id === 'pane-send')?.box, waits: nodes.filter(node => node.desc.startsWith('Remove ')).length, refused: nodes.some(node => node.text === UNREAD) }
    }
    const empty = await look('the message box', shown), one = empty.box[3] - empty.box[1]
    started = running()
    const copy = what => shell(`am start -W -n dev.farcooler.testprovider/.CopyActivity ${what}`)
    const middle = ([a, b, c, d]) => [(a + c) >> 1, (b + d) >> 1]
    const paste = async (on, why) => {
      for (let tries = 3; ; tries--) {
        await sleep(settle)
        const { box: [x, y, , foot], field } = await look(`${why}: the message box`, shown)
        const at = `${x + 40} ${on === 'padding' ? (field[1] + y) >> 1 : Math.min(y + (one >> 1), foot - 1)}`
        shell(`input swipe ${at} ${at} 900`)
        try {
          return tap(await look(`${why}: Paste`, xml => { const found = nodesOf(xml).find(node => node.text === 'Paste' && sized(node)); return found && middle(found.box) }, { all: true, within: Math.min(wait, 10) }))
        } catch (e) { if (lostBy(e) || tries === 1) throw e }
      }
    }
    const until = (why, is) => look(why, xml => { const now = shown(xml); return now && is(now) && now }, { within: Math.min(wait, 20) })
    const tall = {}
    for (const [what, args, words] of [['one line', "--es words 'a line'", 'a line'], ['an emoji', "--es words '✅'", '✅'], ['200 lines', '--ei lines 200', Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join('\n')]]) {
      for (const on of ['words', 'padding']) {
        const why = `${what} by the ${on}`
        copy(args)
        await paste(on, why)
        await until(`${why}: all of it in the box, and Send`, now => now.typed === words && now.send)
        await sleep(settle)
        const now = await look(why, shown), high = now.box[3] - now.box[1]
        tall[what] = high
        if (what === '200 lines' ? high < one * 1.7 : Math.abs(high - one) > 6) throw new Error(`${why}: the box is ${high} px tall, and one line is ${one}`)
        // With words in it too. Android has the word under the finger chosen, which goes for what is pasted.
        copy("--es words '+'")
        await paste(on, `${why}, once more`)
        const { send } = await until(`${why}, once more: what was pasted`, now => now.typed.includes('+'))
        tap(middle(send))
        await until(`${why}: an empty box, once sent`, now => now.typed === empty.typed)
      }
    }
    let waits = 0
    for (const on of ['words', 'padding']) {
      copy('--es file picture.png')
      await paste(on, `a picture by the ${on}`)
      waits++
      const now = await until(`a picture by the ${on}: it waits beside the message`, now => now.waits === waits || now.typed !== empty.typed)
      if (now.typed !== empty.typed) throw new Error(`a picture by the ${on}: the box says "${now.typed}"`)
      if (!now.send) throw new Error(`a picture by the ${on}: no Send`)
    }
    shot('paste')
    copy('--es file broken.png')
    await paste('words', 'a picture that can\'t be read')
    const now = await until('a picture that can\'t be read: nothing says so', now => now.refused)
    if (now.waits !== waits || now.typed !== empty.typed) throw new Error(`a picture that can't be read: ${now.waits} wait, and the box says "${now.typed}"`)
    return { tall, waits }
  })

  for (const writing of [false, true]) {
    const name = writing ? 'slide-writing' : 'slide'
    await check(name, async () => {
      turn(0)
      motion(true)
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
      const [stripX, stripY] = await look('the strip', xml => stripAt(xml, 'Board'))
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

  // The rest is walked as the other walks are, with nothing moving by itself.
  const last = (name, run) => {
    try { run() } catch (e) {
      again(name, lostBy(e) ?? e.message.split('\n')[0])
      try { run() } catch { /* named above, and every check is done */ }
    }
  }
  last('the animations off again', () => motion(false))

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
  // It threw here once, and took every result with it (run 53095801718).
  last('the phone upright again', () => turn(0))
  writeFileSync(join(out, `parts-${form}.json`), JSON.stringify({ results, failures, lost }, null, 2))
  for (const [name, result] of Object.entries(results)) console.log(`${name}: ${JSON.stringify(result)}`)
  console.log(FRAMES_SAY)
  for (const failure of failures) console.error(`failed: ${failure}`)
  if (failures.length) process.exit(1)
}
