#!/usr/bin/env node
// Opens the Mac app and takes its pictures (ov-2260): scripts/mac.sh's `open`, which says what it needs.
//
// The test build, on the stand-in runner's data: the chat and the four lists, each at three widths of the Mac's window,
// then the two columns, dragged, hidden and narrowed (scripts/mac-columns.mjs, ov-2285), then Workspaces beside the chat (scripts/mac-front.mjs, ov-2370), then a Mac's hands on it (ov-2306: scripts/mac-hands.mjs), then the device checks (src/test-setup/mac.ts). Each launch is one screen, and passes once the core has answered,
// the window has been that wide and what the screen is for is in it. Every picture is taken whatever is wrong, and
// what is wrong fails the run at the end.
//
// In the output folder: mac-<screen>-<width>.png and .txt (what the window said it held), parts.json and parts.md (what
// each native part answered), app-<screen>.log, and any crash report. A native part that never answered fails the run.
// So does one that is refused, unless it is for a reason an unsigned app must be refused for (UNSIGNED, ov-2288).
//
// The session key is the Keychain's alone (ov-2264): a real one is left in the app's defaults, where any program can put or
// read one, and the run fails if the app signs with it, or if the defaults hold one of the app's own at the end.
//
// The app draws in the Mac's idiom (ov-2280), so its points are the Mac's. The run fails where the `window` check says
// another idiom, where the window isn't named for what it shows, where a list has no strip under it, where what Needs
// you opens is not named, and where the slide check's line shows (ov-2288).
//
// A window wide enough has the chat in a column of its own instead of the strip (ov-2273, scripts/mac-chat.mjs). There the
// run fails where the column is not there, holds more than the chat, or doesn't hide and come back by ⇧⌘J (ov-2342).
//
// The log server is on 8787, the only port the app knows (src/test-setup/note.ts).
//
// For test/mac.test.mjs, whose stand-in app reads the port from its environment: FC_MAC_SECONDS, other limits;
// FC_MAC_PORT, another port, or 0 for a free one (runs at once must not share one, ov-2293); FC_MAC_SERVER, another
// server.

import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { columnFaults, columnToggles, hasColumn } from './mac-chat.mjs'
import { columns } from './mac-columns.mjs'
import { front } from './mac-front.mjs'
import { boardEdges, ticketEdges } from './mac-edges.mjs'
import { hands } from './mac-hands.mjs'
import { splitView } from './split-mac.mjs'

const here = import.meta.dirname
const PORT = Number(process.env.FC_MAC_PORT ?? 8787) // 8787: src/test-setup/note.ts

export const WINDOWS = [[900, 760], [1280, 832], [1920, 1000]]
/// The screen -fcRun opens, and words that only its own rows have. An identifier is no proof, since an empty list has its
/// own, and nor is a ticket's key: the column beside the list has one too. A row can be one element with all its words
/// in it, so these are looked for within an element's. `\s`, as the app holds some words together with a no-break space.
export const SCREENS = {
  orchestrator: /\bov-\d+(?:['’]s\sagent)?\sasks:|What\sis\swaiting\son\sme\?|Anything\selse\?/,
  needs: /Ready\sfor\sreview:\sPasskey\srefusals/,
  board: /\bIn\sprogress\b/,
  landings: /Push:\sone\snotice\sper\squestion/,
  home: /Sign\sin\sand\srunners/,
}
/// What each screen's window is named (ov-2280): the core's words for it.
export const NAMES = { orchestrator: 'Orchestrator', needs: 'Needs you', board: 'Board', landings: 'Landings', home: 'Home' }
/// The strip's button (wiring/strip.tsx). The system's bar accessory draws it, which a Mac may not (ov-2280).
const STRIP = /^strip-ask$/
/// src/test-setup/Device.tsx's RUN on a Mac.
export const PARTS = ['window', 'keychain', 'noticeKey', 'notices', 'pushToken', 'camera', 'updates', 'plantedKey', 'sessionKey', 'alone']
/// The session key left in the app's defaults (src/test-setup/mac.ts), and what the app called each it kept there.
const PLANTED = 'fc-test-planted', KEPT = 'fc.session.se.'
/// The names of the session keys in `defaults read`'s words.
export const keysIn = text => [...new Set([...text.matchAll(/fc\.session\.s[ew]\.([\w.-]+)/g)].map(found => found[1]))]
/// The ticket Needs you opens by itself (src/fixture.ts), which its column names (ov-2288).
export const OPENED = /^Board:\skeep\sthe\stab\sacross\sa\sreload$/
/// What the slide check says, which only a launch that asks for it may show.
const SLIDE = /^\{"n":\d+/
/// The refusals an unsigned app must get, each by its own words. Any other is a fault.
export const UNSIGNED = {
  keychain: /A required entitlement is not present/,
  noticeKey: /-34018\b/,
  pushToken: /Notifications are not allowed for this application/,
  plantedKey: /-34018\b/,
  sessionKey: /-34018\b/,
  alone: /ASAuthorizationError 1004\b.*does not have an application identifier/,
}
/// What a part said, with what came with it.
const words = note => `${note.text ?? ''} ${note.detail ?? ''}`.replaceAll(/\s+/g, ' ')
export const expected = (name, note) => !note.ok && (UNSIGNED[name]?.test(words(note)) ?? false)
export const SECONDS = { start: 90, drawn: 20, settle: 1, columns: 1.5, server: 15, answer: 5, parts: 150, hand: 5, note: 0.3, chat: 300, hands: 480, ...JSON.parse(process.env.FC_MAC_SECONDS ?? '{}') }

const sleep = seconds => new Promise(done => setTimeout(done, seconds * 1000))
async function until(seconds, look) {
  for (const end = Date.now() + seconds * 1000; ;) {
    const found = await look()
    if (found || Date.now() >= end) return found
    await sleep(0.5)
  }
}
/// A PNG's own width and height.
export const sizeOf = png => [png.readUInt32BE(16), png.readUInt32BE(20)]
export const holds = (lines, what) => lines.some(line => line.words.some(word => what.test(word)))
const cell = text => String(text ?? '').replaceAll('|', '\\|').replaceAll(/\s+/g, ' ')
export const table = notes => ['| Native part | Answered | What it said |', '|---|---|---|',
  ...PARTS.map(name => { const n = notes.find(note => note.what === `device: ${name}`); return `| ${name} | ${n ? n.ok ? 'yes' : expected(name, n) ? 'refused, as unsigned' : 'refused' : 'never'} | ${cell(n?.text)}${n?.detail ? ` (${cell(n.detail)})` : ''} |` })].join('\n')

async function main([given, folder, mode = 'open']) {
  if (!given || !folder) { console.error('usage: scripts/mac.sh open <test build\'s .app> <output folder>'); return 64 }
  const app = resolve(given), out = resolve(folder), name = basename(app, '.app')
  const program = join(app, 'Contents/MacOS', name)
  if (!existsSync(program)) { console.error(`${app} is no Mac app: it has no Contents/MacOS/${name}`); return 1 }
  mkdirSync(out, { recursive: true })
  const wrong = []
  const fail = text => { wrong.push(text); console.log(`FAILED: ${text}`) }
  const call = (command, args, seconds = 30) => {
    const { status, stdout, stderr, error } = spawnSync(command, args, { encoding: 'utf8', timeout: seconds * 1000, maxBuffer: 1 << 26 })
    if (status !== 0) throw new Error(`${basename(command)} ${args[0]}: ${(stderr || error?.message || `ended with ${status}`).trim()}`)
    return stdout
  }
  const tool = join(mkdtempSync(join(tmpdir(), 'fc-mac-')), 'mac-window')
  call('swiftc', ['-swift-version', '5', join(here, 'mac-window.swift'), '-o', tool], 180)
  const answers = args => call(tool, args.map(String), 60).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  // A size is asked for again where it didn't hold. The app opens as it was left, which here is as the launch before was
  // made, and that can land over the first size asked of it: run 53157145850 had 1920 for 900 (ov-2342).
  const ask = (...args) => {
    let said = answers(args)
    for (let again = 0; args[0] === 'size' && again < 2 && said[0].width !== args[2]; again++) {
      console.log(`size: asked for ${args[2]} wide, and it is ${said[0].width} (AXError ${said[0].set}); asking again`)
      said = answers(args)
    }
    return said
  }

  const server = spawn(process.execPath, [process.env.FC_MAC_SERVER ?? join(here, '../local/server.mjs'), '--port', String(PORT)], { stdio: ['ignore', 'pipe', 'pipe'] })
  // Both pipes are read to the end, or a full one would stop the server. Its own line gives the port.
  let port, ended, printed = '', complaint = ''
  server.stdout.on('data', data => { if (!port) port = /local test setup on 127\.0\.0\.1:(\d+),/.exec(printed += data)?.[1] })
  server.stderr.on('data', data => { complaint = (complaint + data).slice(-4000) })
  server.once('close', code => { ended = /^Error: .*$/m.exec(complaint)?.[0] ?? `it ended with ${code}` })
  // Bounded: what accepts and never answers would hold a bare fetch for five minutes.
  const log = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/log`, { signal: AbortSignal.timeout(SECONDS.answer * 1000) })).json() } catch { return null } }
  const pids = () => (spawnSync('pgrep', ['-f', program], { encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean).map(Number)
  const quit = async () => {
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      for (const pid of pids()) try { process.kill(pid, signal) } catch {}
      if (await until(5, () => !pids().length)) return
    }
  }
  /// The app on `screen`, once its core has answered. Its notes are those after `from`.
  const launch = async (screen, ...more) => {
    await quit()
    const from = (await log()).length
    const said = join(out, `app-${screen}.log`)
    call('open', ['-n', '-a', app, '--stdout', said, '--stderr', said, '--args', '-ApplePersistenceIgnoreState', 'YES', '-fcRun', screen, ...more], 60)
    const notes = async () => (await log() ?? []).slice(from)
    const start = await until(SECONDS.start, async () => (await notes()).find(note => note.what === 'core: start'))
    const [pid] = pids()
    if (!pid) throw new Error('the app is not running')
    return { pid, notes, start, said }
  }

  try {
    await until(SECONDS.server, () => port || ended)
    if (!port) throw new Error(ended ? `the log server did not start on port ${PORT}: ${ended}` : `waited ${SECONDS.server} s for the log server to listen on port ${PORT}`)
    if (!await until(SECONDS.server, log)) throw new Error(`waited ${SECONDS.server} s for http://127.0.0.1:${port}/log, which never answered`)
    process.env.FC_MAC_PORT = port // for the test's stand-in app
    if (process.platform === 'darwin') console.log(call('sw_vers', []).trim())
    console.log('display', JSON.stringify(ask('display', WINDOWS.at(-1)[0])[0]))

    if (mode === 'split') {
      await splitView({ launch, ask, call, until, sleep, fail, out })
      return wrong.length ? 1 : 0
    }

    for (const [screen, what] of Object.entries(SCREENS)) {
      try {
        const { pid, start } = await launch(screen)
        if (!start) fail(`${screen}: the core never answered`)
        else if (!start.ok) fail(`${screen}: the core said ${start.text}`)
        let field = null // the search field's height at the first width
        for (const [width, height] of WINDOWS) {
          const file = join(out, `mac-${screen}-${width}`)
          const [shape] = ask('size', pid, width, height)
          let held = []
          const drawn = await until(SECONDS.drawn, () => { held = ask('read', pid); return holds(held, what) })
          // The column comes once the app has heard how wide the system's sidebar is.
          const beside = hasColumn(width)
          if (beside) await until(SECONDS.drawn, () => { held = ask('read', pid); return !columnFaults(held).length })
          await sleep(SECONDS.settle) // the window's own animation
          call('screencapture', ['-x', '-o', `-l${shape.id}`, `${file}.png`])
          writeFileSync(`${file}.txt`, held.map(line => `${line.role}\t${line.words.join('\t')}`).join('\n') + '\n')
          const [wide, tall] = sizeOf(readFileSync(`${file}.png`))
          console.log(`${screen} at ${width}: the window is ${shape.width} × ${shape.height}, the picture ${wide} × ${tall}`)
          if (shape.width !== width) fail(`${screen}: the window is ${shape.width} wide, not ${width}`)
          else if (wide % width) fail(`${screen}: the picture is ${wide} wide, for a window of ${width}`)
          if (!drawn) fail(`${screen} at ${width}: nothing in the window is ${what}`)
          const named = held.find(line => line.role === 'AXWindow')?.words ?? []
          // Beside the chat the lists always show, so the chat's own launch is named for one of them.
          const names = beside && screen === 'orchestrator' ? Object.values(NAMES).filter(name => name !== NAMES.orchestrator) : [NAMES[screen]]
          if (!names.some(name => named.includes(name))) fail(`${screen} at ${width}: the window is named ${named.join(', ') || 'nothing'}, not ${names.join(' or ')}`)
          if (screen === 'needs' && !holds(held.filter(line => line.role !== 'AXWindow'), OPENED)) fail(`${screen} at ${width}: the opened ticket is not named`)
          // One edge for title, search field and rows, at every width (ov-2343).
          if (screen === 'board' || screen === 'needs') {
            const { faults, measured } = screen === 'board' ? boardEdges(held) : ticketEdges(held, OPENED)
            console.log(`${screen} at ${width}: edges ${JSON.stringify(measured)}`)
            for (const fault of faults) fail(`${screen} at ${width}: ${fault}`)
            if (measured?.field) {
              if (field !== null && field !== measured.field) fail(`${screen} at ${width}: the search field is ${measured.field} tall, and was ${field}`)
              field = measured.field
            }
          }
          if (holds(held, SLIDE)) fail(`${screen} at ${width}: the slide check's line shows`)
          if (beside) {
            const faults = columnFaults(held)
            for (const fault of faults) fail(`${screen} at ${width}: ${fault}`)
            if (!faults.length) for (const fault of await columnToggles({ ask, pid, until, seconds: SECONDS.hand })) fail(`${screen} at ${width}: ${fault}`)
          } else if (screen !== 'orchestrator' && !holds(held, STRIP)) fail(`${screen} at ${width}: there is no strip under the list`)
        }
      } catch (error) {
        fail(`${screen}: ${error.message}`)
      }
    }

    try {
      await columns({ launch, ask, call, until, sleep, settle: SECONDS.columns, hand: SECONDS.hand, fail, out })
    } catch (error) {
      fail(`columns: ${error.message}`)
    }

    try {
      await front({ launch, ask, call, until, sleep, settle: SECONDS.columns, hand: SECONDS.hand, fail, out })
    } catch (error) {
      fail(`front: ${error.message}`)
    }

    if (SECONDS.hands) await hands({ launch, ask, call, until, sleep, fail, out, seconds: SECONDS })

    let id = ''
    try {
      await quit()
      id = call('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', '--', join(app, 'Contents/Info.plist')]).trim()
      call('defaults', ['write', id, KEPT + PLANTED, '-data', ask('blob')[0].blob])
      const { notes } = await launch('device')
      const answered = async () => (await notes()).filter(note => PARTS.some(part => note.what === `device: ${part}`))
      // Each part, not as many notes as there are parts: the page can be made again and run its checks twice, and then
      // there were enough notes before the last had answered (ov-2280).
      const heard = notes => PARTS.every(part => notes.some(note => note.what === `device: ${part}`))
      await until(SECONDS.parts, async () => heard(await answered()))
      const said = await answered()
      writeFileSync(join(out, 'parts.json'), JSON.stringify(said, null, 2))
      writeFileSync(join(out, 'parts.md'), table(said) + '\n')
      console.log(table(said))
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### The Mac app's native parts\n\n${table(said)}\n`)
      for (const part of PARTS) {
        const own = said.filter(note => note.what === `device: ${part}`)
        if (!own.length) fail(`${part} never answered`)
        const bad = own.find(note => !note.ok && !expected(part, note))
        if (bad) fail(`${part} was refused: ${words(bad)}`)
        // A runner that turns the session key's signature down is a refusal too (Device.tsx).
        else if (part === 'sessionKey' && own.some(note => /REFUSED/.test(words(note)))) fail(`${part}: ${words(own[0])}`)
      }
      // As another program reads them. The planted one has to be there, or this looked in the wrong place.
      const kept = keysIn(call('defaults', ['read', id]))
      if (!kept.includes(PLANTED)) fail('the session key left in the app’s defaults was not found there')
      for (const alias of kept) if (alias !== PLANTED) fail(`the session key ${alias} is in the app's defaults, where any program can read it`)
      const window = said.find(note => note.what === 'device: window')
      if (window && !window.text.includes('the Mac’s idiom')) fail(`the app is not in the Mac's idiom: ${window.text}`)
    } catch (error) {
      fail(`the native parts: ${error.message}`)
    } finally {
      if (id) spawnSync('defaults', ['delete', id, KEPT + PLANTED], { timeout: 30_000 })
    }
  } catch (error) {
    fail(error.message)
  } finally {
    writeFileSync(join(out, 'log.json'), JSON.stringify(await log(), null, 2))
    if (wrong.length) {
      // The whole screen shows an alert of macOS's that is over the app.
      spawnSync('screencapture', ['-x', join(out, 'screen.png')], { timeout: 30_000 })
      const crashes = join(homedir(), 'Library/Logs/DiagnosticReports')
      if (existsSync(crashes)) for (const file of readdirSync(crashes)) if (file.startsWith(name)) cpSync(join(crashes, file), join(out, file))
    }
    await quit()
    server.kill()
  }
  if (wrong.length) console.log(`\n${wrong.length} wrong:\n${wrong.join('\n')}`)
  // With the pictures: whoever is given those has no log of the run.
  writeFileSync(join(out, 'wrong.txt'), wrong.map(text => text + '\n').join(''))
  // The run's own too, which GitHub shows to anyone, ten to a step. A job's log is only for someone signed in.
  if (process.env.GITHUB_ACTIONS) for (const text of wrong.length > 10 ? [...wrong.slice(0, 9), `and ${wrong.length - 9} more`] : wrong) console.log(`::error::${text.replaceAll('%', '%25').replaceAll('\n', '%0A')}`)
  return wrong.length ? 1 : 0
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) process.exit(await main(process.argv.slice(2)))
