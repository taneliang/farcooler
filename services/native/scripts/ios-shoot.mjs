#!/usr/bin/env node
// Takes the frame's pictures on iOS Simulators, and turns them (ov-2137):
// ios-shell-shots.sh's `shoot` and `turn`, which say what is taken. `split` is the trial of the system's split view
// (ov-2274): its pictures, and in split.md what the columns did at each step.
//
// Every step has a time limit, held from here: a call that hangs in simctl, in
// xcodebuild or in XCTest can't time itself. The UI test names each thing it is
// about to do in a file ($FC_STEPS), and the step lasts until the next name. One that
// passes its limit is said, with the Simulator's state beside the pictures
// (stuck-*.txt and .png), and stopped. The pictures that are left, or the next size, still go on.
//
// The test asks for what XCTest can't do, and is answered in a file beside that one: iPhone Duo folded, opened and
// turned, by ios-frame/duo-pose.c inside the Simulator, and the look changed (ov-2230). And the app ended, which XCTest
// can fail at on a tired Mac (ov-2330).
//
// Each size also has a time to be done by, counted from the set's start, so a slow
// one takes no time that is kept for another. One done early leaves its rest to those after it.
// iPhone Duo's is late enough for the slowest boot that its limit allows. native.yml takes it alone (ov-2230); the
// other sizes are for a Mac at hand.
//
// A Simulator that has just booted for the first time goes on working for minutes, and a Mac
// at load 364 didn't install the app in 60 s. So the app is installed once the Mac is usable,
// or once that wait has had its time, and an install that fails is tried once more (ov-2139).
//
// On a CI Mac the services that no walk needs are stopped as soon as it has booted, the Mac's own indexing too, and what
// was busy is said where anyone can read it. A walk with a step stuck while the Mac is over its load waits for it, and
// starts again on the same Simulator if its time has room for that (ov-2349).
//
// FC_SET_STARTED (seconds since 1970): when the set began, if not now.
// FC_LIMITS ("boot=1,turn=2"): other limits, for test/ios-frame.test.mjs.
// FC_LOCAL_PORT: another port for the local log that `split` reads, for the same test.
// FC_BARS ("one"): the walks that `split` takes, of `one` and `both`, `app`: the app as it ships (ov-2285), and
// `system`: the same, asked to have the system's columns where it has ours, as on an iPad. `boot` walks nothing: the
// Simulator is started and the app opened on it, with no UI test, and a picture taken (ov-2310).
// FC_SEEN ("15"): that often, in seconds, the Simulator's screen is kept (seen-<size>.png) and the Mac's load and memory are
// said (seen-<size>.tsv), so both are there when a step hangs and nothing answers any more. And a Mac that has had no memory
// left for a minute, or hasn't answered, has its Simulator ended (ov-2310).
// FC_SECONDS: the time that it has for each size.
// FC_KEEP: its Simulator stays up, for the next walk. `sound`: only if the app was installed and no step was cut short, so that a
// walk which merely failed doesn't cost the next a boot (ov-2310).
// FC_CLOCK (40): seconds that pass here in each real one, so that test can replay a slow Mac.

import { execFile, spawn } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { basename, join, resolve } from 'node:path'

import { lacks, splitTable } from './split-mac.mjs'

/// Seconds. The UI test's own are named by their first word, as FrameTests.swift's `step` has them.
export const LIMITS = {
  find: 30, // simctl's list, and making a device when there is none
  boot: 540, // a first boot took 157 to 519 s (reports/ov-1972)
  hush: 60, // the services that no walk needs, stopped: what isn't by then runs on
  settle: 300, // the Mac, after a boot: less when the size's time is short
  install: 140, // over 60 s at load 364 on 3 cores
  quit: 30, // the app, by simctl
  ending: 30, // until XCTest knows: its 10 s wait, and what it reads of the app around it
  look: 15, // light or dark
  fold: 30, // iPhone Duo, or open it
  hold: 20, // it another way up
  said: 20, // what the split view's trial says of itself, from the local log
  start: 120, // xcodebuild, until the UI test names its first step
  launch: 75, // the app, until it draws
  turn: 45, // and until the app has the other shape
  picture: 30,
  read: 30, // the thread, from the screen
  scroll: 30, // one pull of it
  type: 30,
  slide: 30, // the chat, away or back
  finish: 60, // a test's end, and a failure's picture
  state: 10, // each thing asked of a Simulator that hung, all at once
  stop: 20, // shutting it down, and 5 for ending what is left of a test
  straighten: 10, // one picture, by sips
}

/// A Mac is usable at this many waiting threads a core or fewer, in the last minute's average. That takes 163 s to
/// fall from 364 on 3 cores, however idle the Mac is by then, so a lower number would mostly wait for the average.
export const USABLE_LOAD = 8
/// Seconds that a walk started again must have left. The Duo's walk with one bar took 202 s in run 53171735884, with no boot.
export const WALK_SECONDS = 240
/// A Simulator's services that no walk needs (ov-2349): Spotlight, widgets and wallpaper, Siri and what learns from its use, photo
/// analysis, and the health, news, weather, maps and tips apps'. The names are MobAI-App/simslim's and bajutsu-e2e/bajutsu's
/// lists of them, and none is proven against this runtime: the walk says which weren't there. Left running, since the app, XCTest
/// or a share sheet may ask for them: apsd, assetsd, assistantd, gamed, liveactivitiesd, mobileassetd and sharingd.
export const UNNEEDED = [
  'searchd', 'searchtoold', 'spotlightknowledged', 'spotlightknowledged.updater', 'corespotlightservice', 'parsecd', 'parsec-fbf',
  'chronod', 'PosterBoard',
  'assistant_service', 'assistant_cdmd', 'siriactionsd', 'siriinferenced', 'siriknowledged', 'sirittsd', 'siri.context.service', 'corespeechd', 'voiced',
  'intelligenceplatformd', 'intelligencecontextd', 'intelligenceflowd', 'intelligencetasksd', 'generativeexperiencesd', 'knowledgeconstructiond',
  'modelcatalogd', 'modelmanagerd', 'mlhostd', 'mlruntimed', 'suggestd', 'proactiveeventtrackerd', 'triald',
  'photoanalysisd', 'photosface', 'mediaanalysisd', 'mediaanalysisd.service',
  'healthd', 'healthappd', 'healthcontentd', 'healtheventsd', 'healthrecordsd', 'newsd', 'weatherd', 'Maps.mapssyncd', 'Maps.mapspushd', 'navd', 'tipsd',
].map(name => `com.apple.${name}`)
/// Of what `ps -Ao pcpu,comm` says, the programs with the most CPU, those of one name added up.
export function busiest(said, most = 6) {
  const all = new Map()
  for (const line of said.split('\n')) {
    const [, cpu, command] = /^ *(\d+\.\d+) +(\D.*)$/.exec(line) ?? []
    if (command) all.set(basename(command), (all.get(basename(command)) ?? 0) + Number(cpu))
  }
  return [...all].filter(([, cpu]) => cpu >= 1).sort((a, b) => b[1] - a[1]).slice(0, most).map(([name, cpu]) => `${name} ${Math.round(cpu)}%`).join(', ') || 'unknown'
}
/// And with this much memory free, or free for the asking: `available`, below.
export const USABLE_MB = 500
/// The most memory that the app or its UI test may take. GitHub's Mac has 7 GB: with that gone it answers nothing, its steps'
/// own limits too, and the pictures already taken are lost with it (run 53034682917, an iPad).
export const MOST_MB = 2500
/// Of what `ps -Ao pid,rss,comm` says, the one of a test's two programs that has the most memory.
export function biggest(said, app) {
  return said.split('\n').flatMap(line => {
    const [, pid, kb, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? []
    const who = command?.includes(`/${app}/`) ? 'the app' : command?.includes('/Frame-Runner.app/') ? 'the UI test' : null
    return who ? [{ who, pid: Number(pid), mb: Math.round(kb / 1024) }] : []
  }).sort((a, b) => b.mb - a.mb)[0]
}
/// Seconds that the Mac may say it is out of memory, or not answer, before its Simulator is ended (FC_SEEN). A first boot may be short of it
/// for a while. One that stays so stops answering, and then neither this script's limits nor the workflow's are kept.
export const SPENT_SECONDS = 60
/// What `sysctl kern.memorystatus_vm_pressure_level` says of a Mac that is out of memory. 1 is normal, and 2 a warning.
const CRITICAL = 4
/// Of what `ps -Ao pid,ppid,command` says, every process of one Simulator: its launchd_sim, and all that has come of that.
export function processesOf(said, udid) {
  const all = said.split('\n').flatMap(line => {
    const [, pid, parent, command] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? []
    return command === undefined ? [] : [{ pid: Number(pid), parent: Number(parent), command }]
  })
  const found = all.filter(({ command }) => /(^|\/)launchd_sim /.test(command) && command.includes(`/${udid}/`)).map(({ pid }) => pid)
  for (const pid of found) found.push(...all.filter(({ parent }) => parent === pid).map(child => child.pid))
  return found
}
/// Seconds that the wait for a usable Mac leaves for the pictures: iPhone Duo's 40, by an estimate of 5 launches, 20
/// poses, 20 changes of look and 40 pictures.
export const PICTURES_SECONDS = 420

/// Seconds from the set's start by which each size has its pictures.
export const DONE_BY = { duo: 1620, phone: 2100, 'ipad-mini': 2400, 'ipad-13': 2700 }
/// The split view's walk (`split`) has this for each size, from its own start: a boot, and a walk with one bar and with both.
export const SPLIT_SECONDS = 1740
/// The turning checks come after every size's pictures, in what is left until then.
export const SET_SECONDS = 3000
/// The most that one size's turning check takes of it.
export const TURNING_SECONDS = 300

/// Kept at a size's end, to stop what runs, ask for its state and shut it down.
export const CLOSING = 40

/// What is taken: Needs you with its questions and with none, a ticket beside its list, the Board, and the chat.
export const SCREENS = ['needs', 'nothing', 'ticket', 'board', 'orchestrator']
/// In an order that takes one fold or one turn from each to the next.
export const posesOf = size => size === 'duo' ? ['folded-upright', 'folded-side', 'open-side', 'open-upright'] : ['upright', 'side']
/// `<screen>/<pose>/<look>` for each picture of a size, the look changed at every other pose alone.
export const shotsOf = size => SCREENS.flatMap(screen => posesOf(size).flatMap((pose, i) =>
  (i % 2 ? ['dark', 'light'] : ['light', 'dark']).map(look => `${screen}/${pose}/${look}`)))
/// The picture's file.
export const fileOf = (size, shot) => { const [screen, pose, look] = shot.split('/'); return `ios-${size}-${pose}-${screen}-${look}.png` }

/// What a walk of the split view has to have seen (FrameTests.swift's testSplitView) to answer for folding and going back.
export const SPLIT_SEEN = [
  ['a ticket opened', 'no ticket is open', said => said.open],
  ['the ticket, folded or turned', 'the chat is over the ticket', said => !said.chat],
  ['a swipe back', 'the chat is over the ticket', said => !said.chat],
  ['the ticket again', 'no ticket is open', said => said.open],
  ['the ticket, opened or turned back', 'the walk had no answer', () => true],
  ['the chat, typed in', 'the chat isn\'t open', said => said.chat],
  ['the chat, folded or turned', 'the chat isn\'t open', said => said.chat],
]
/// The walks of the app itself, and not of the trial's window.
const SHIPPED = new Set(['app', 'system'])
/// Seconds between two looks at the Simulator's screen and at the Mac, or 0 for none.
const SEEN = Number(process.env.FC_SEEN) || 0
/// The local test setup, which the app sends its notes to (src/test-setup/note.ts).
const PORT = Number(process.env.FC_LOCAL_PORT ?? 8787)
const notes = async () => { try { return await (await fetch(`http://127.0.0.1:${PORT}/log`, { signal: AbortSignal.timeout(5000) })).json() } catch { return null } }

const NAMES = { duo: /^iPhone Duo/, phone: /^iPhone 1[5-9]/, 'ipad-mini': /^iPad mini/, 'ipad-13': /^iPad (Pro|Air) .*13/ }
const APP = 'dev.farcooler.spike.test'
const RUNNER = 'dev.farcooler.spike.frame.xctrunner'

const born = Date.now() / 1000, speed = Number(process.env.FC_CLOCK) || 1
const now = () => born + (Date.now() / 1000 - born) * speed
const wait = seconds => new Promise(done => setTimeout(done, seconds * 1000))
const say = words => console.log(`${new Date().toTimeString().slice(0, 8)} ${words}`)
const text = file => existsSync(file) ? readFileSync(file, 'utf8') : ''

/// MB that a program could have now, of what vm_stat says: free pages, and those of files and caches, which macOS gives
/// up when asked. Not freemem(), which is the free pages alone: macOS fills those with files, so they are few on an idle Mac too.
export function available(said) {
  const page = Number(/page size of (\d+) bytes/.exec(said)?.[1])
  const pages = ['Pages free', 'Pages purgeable', 'File-backed pages'].map(name => Number(new RegExp(`${name}: +(\\d+)`).exec(said)?.[1]))
  const bytes = page * pages.reduce((sum, n) => sum + n)
  return Number.isFinite(bytes) ? Math.round(bytes / 2 ** 20) : undefined
}

/// A step passed its own limit: it may hang.
class Stuck extends Error {}
/// The size's time ended during a step, which says nothing against the step.
class OutOfTime extends Error {}

/// Runs a command with its output in `log`, and gives its exit code. `over()` is asked four times a second, and what
/// it says, or the error it gives, ends the command and all it started. One that can't be ended is left: nothing waits for it.
async function run(command, args, { log, env, over }) {
  const out = openSync(log, 'a')
  const child = spawn(command, args, { detached: true, stdio: ['ignore', out, out], env: { ...process.env, ...env } })
  closeSync(out)
  let code
  const ended = new Promise(done => {
    child.on('exit', (status, signal) => { code = status ?? signal; done() })
    child.on('error', error => { appendFileSync(log, `${error}\n`); code = 'not started'; done() })
  })
  while (code === undefined) {
    const why = over()
    if (why) {
      for (const signal of ['SIGTERM', 'SIGKILL']) {
        // Its whole group, though the command itself may have ended.
        try { process.kill(-child.pid, signal) } catch { break }
        await Promise.race([ended, wait(2)])
        if (signal === 'SIGTERM') await wait(0.2)
      }
      child.unref()
      throw why instanceof Error ? why : new Stuck(why)
    }
    await Promise.race([ended, wait(Math.max(0.02, 0.25 / speed))])
  }
  return code
}

/// One size's work: its Simulator, and the time it has.
class Size {
  constructor(size, set, end) {
    Object.assign(this, { size, set, end, failed: false, stopped: 0, at: 'start' })
  }

  fail(words) {
    this.failed = true
    say(`${this.size}: ${words}`)
    this.public('error', words)
  }

  /// The run's own too, which GitHub shows to anyone. A job's log is only for someone signed in.
  public(level, words) {
    if (process.env.GITHUB_ACTIONS) console.log(`::${level}::${`${this.size}: ${words}`.replaceAll('%', '%25').replaceAll('\n', '%0A')}`)
  }

  /// Whether only the closing's time is left.
  get late() { return now() >= this.end - CLOSING }

  limit(name) { return this.set.limits[name.split(' ')[0]] ?? this.set.limits.launch }

  /// Whether a step begun at `began` has had its time, or the size has, and which.
  over(name, began) {
    const took = now() - began
    if (this.spent) return `'${name}' left the Mac with no memory, or no answer, for ${SPENT_SECONDS} s, and the Simulator was ended`
    if (took >= this.limit(name)) return `'${name}' passed its limit of ${this.limit(name)} s`
    if (this.late) return new OutOfTime(`${Math.round(took)} s into '${name}', whose own limit is ${this.limit(name)} s`)
  }

  /// Said as it starts, so that the log of a run that was cut off says where it was (ov-2274).
  begins(name) { this.at = name; say(`${this.size}: ${name} begins, ${this.limit(name)} s at most`) }

  took(name, began) {
    const seconds = (now() - began).toFixed(1)
    say(`${this.size}: ${name}, ${seconds} s of ${this.limit(name)}`)
    appendFileSync(join(this.set.out, 'steps.tsv'), `${this.size}\t${name}\t${seconds}\t${this.limit(name)}\n`)
  }

  /// One command that is one step. The name's first word has its limit, and is in its log's name: letters only, since
  /// upload-artifact refuses a whole folder for one file name with a colon in it.
  async step(name, args, command = 'xcrun') {
    const began = now(), log = join(this.set.out, `${this.size}-${name.split(' ')[0]}.log`)
    this.begins(name)
    const code = await run(command, args, { log, over: () => this.over(name, began) })
    this.took(name, began)
    if (code !== 0) throw new Error(`${name} failed (${code}): ${text(log).trim().split('\n').slice(-5).join(' / ')}`)
    return text(log)
  }

  /// What went wrong, said; and when something was stopped, the Simulator's state. `again`: it is tried once more, so
  /// the size hasn't failed yet. `busy`: on a Mac over its load, which isn't yet called stuck.
  async caught(error, again = false, busy = false) {
    const [words, name] = error instanceof Stuck ? [busy ? 'the Mac is busy: ' : 'STUCK: ', 'stuck'] : error instanceof OutOfTime ? ['OUT OF TIME: ', 'out-of-time'] : ['']
    if (again) say(`${this.size}: ${words}${error.message}; trying once more`)
    else this.fail(words + error.message)
    if (name) await this.state(words + error.message, `${name}-${this.size}-${++this.stopped}`)
  }

  /// How busy the Mac is: its load and memory in words, and which of the two are not yet usable. Memory that can't be
  /// read is not waited for.
  async mac() {
    const log = join(this.set.out, `${this.size}-mac.log`), began = now(), cores = cpus().length
    writeFileSync(log, '')
    await run('sh', ['-c', 'sysctl -n vm.loadavg; vm_stat; ps -Ao pcpu,comm'], { log, over: () => now() - began >= this.set.limits.state && 'no answer' }).catch(() => {})
    const said = text(log), memory = available(said)
    const load = /^\{ ([\d.]+) ([\d.]+) ([\d.]+) \}/m.exec(said)?.slice(1).map(Number) ?? loadavg()
    return {
      busiest: busiest(said),
      words: `load ${load.map(n => n.toFixed(1)).join(' ')} on ${cores} cores, ${memory ?? 'unknown'} MB of memory to be had`,
      busy: [
        ...load[0] > USABLE_LOAD * cores ? [`load at ${USABLE_LOAD * cores} or less`] : [],
        ...memory < USABLE_MB ? [`${USABLE_MB} MB of memory`] : [],
      ],
    }
  }

  /// Waits until the Mac is usable, or for as long as leaves time for `tries` installs at their limit and for the
  /// pictures. The app is installed after it either way: a busy Mac may still do it.
  async settle(tries) {
    const { settle, install, state } = this.set.limits
    await this.usable(Math.min(settle, this.end - CLOSING - this.set.after - tries * install - (tries - 1) * (state + 5) - now()))
  }

  /// Waits until the Mac is usable, `most` seconds at most, and says what keeps it busy.
  async usable(most) {
    const began = now()
    most = Math.max(0, most)
    for (let next = began; ;) {
      const { words, busy, busiest } = await this.mac(), took = Math.round(now() - began)
      if (!busy.length) {
        say(`${this.size}: the Mac is usable after ${took} s: ${words}`)
        break
      }
      if (took >= most) {
        const still = `the Mac is STILL BUSY after ${took} s of ${Math.round(most)}, going on: ${words}, not ${busy.join(' and ')}; busiest: ${busiest}`
        say(`${this.size}: ${still}`)
        this.public('warning', still)
        break
      }
      if (now() >= next) {
        say(`${this.size}: waiting up to ${Math.round(most - took)} s for ${busy.join(' and ')}: ${words}; busiest: ${busiest}`)
        next = now() + 30
      }
      await wait(Math.min(5, most - took) / speed)
    }
    this.took('settle', began)
  }

  /// On a CI Mac alone, since a Simulator remembers what was turned off: says what is busy after the boot, stops the
  /// Mac's indexing and the Simulator's UNNEEDED services. Nothing here fails a run, and all of it has `hush`'s limit.
  async hush() {
    if (!process.env.CI) return
    const { words, busiest } = await this.mac()
    say(`${this.size}: after the boot: ${words}; busiest: ${busiest}`)
    this.public('notice', `after the boot: ${words}; busiest: ${busiest}`)
    const began = now(), log = join(this.set.out, `${this.size}-hush.log`)
    this.begins('hush')
    const late = () => now() - began >= this.limit('hush'), CUT = 'no time left'
    const ask = async (command, args, name = log) => await run(command, args, { log: name, over: () => late() && CUT }).catch(error => error.message)
    await ask('sudo', ['-n', 'mdutil', '-a', '-i', 'off'])
    const launchctl = ['simctl', 'spawn', this.udid, 'launchctl']
    const list = join(this.set.out, `${this.size}-services.log`)
    writeFileSync(list, '')
    const listed = await ask('xcrun', [...launchctl, 'list'], list)
    if (listed !== 0) {
      say(`${this.size}: no service stopped: the Simulator's services weren't listed (${typeof listed === 'number' ? `exit ${listed}` : listed})`)
      return this.took('hush', began)
    }
    // A Simulator kept from an earlier walk has them off already: they aren't loaded, and it says they are disabled.
    const off = join(this.set.out, `${this.size}-disabled.log`)
    writeFileSync(off, '')
    await ask('xcrun', [...launchctl, 'print-disabled', 'system'], off)
    const disabledBefore = new Set([...text(off).matchAll(/"([^"]+)" => (?:disabled|true)/g)].map(([, label]) => label))
    const loaded = new Set(text(list).split('\n').map(line => line.split(/\s+/).at(-1)))
    const found = UNNEEDED.filter(label => loaded.has(label)), left = [...found], refused = [], unasked = []
    // Disabled first, so that nothing starts it again once it is stopped. A few at a time: each is a process of its own.
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let label; !late() && (label = left.shift());) {
        const disabled = await ask('xcrun', [...launchctl, 'disable', `system/${label}`])
        const stopped = disabled === CUT ? CUT : await ask('xcrun', [...launchctl, 'bootout', `system/${label}`])
        if (stopped === CUT) unasked.push(label)
        else if (disabled !== 0 || stopped !== 0) refused.push(label)
      }
    }))
    unasked.push(...left)
    const short = labels => labels.map(label => label.replace('com.apple.', '')).join(' ') || 'none'
    const absent = UNNEEDED.filter(label => !loaded.has(label))
    const already = absent.filter(label => disabledBefore.has(label))
    say([
      `${this.size}: ${found.length - refused.length - unasked.length} services stopped; refused: ${short(refused)}`,
      ...unasked.length ? [`not done in ${this.limit('hush')} s: ${short(unasked)}`] : [],
      ...already.length ? [`off already: ${short(already)}`] : [],
      `not there: ${short(absent.filter(label => !disabledBefore.has(label)))}`,
    ].join('; '))
    this.took('hush', began)
  }

  /// Looks at the Simulator's screen and at the Mac until the size is done (FC_SEEN). Nothing waits for a look: one that
  /// hangs is ended by its own limit, and the picture before it stays.
  async watch() {
    const log = join(this.set.out, `${this.size}-seen.log`), file = join(this.set.out, `seen-${this.size}`)
    const ask = async (command, args) => {
      const began = now()
      writeFileSync(log, '')
      return await run(command, args, { log, over: () => now() - began >= this.set.limits.state && 'no answer' }).catch(() => 'no answer')
    }
    appendFileSync(`${file}.tsv`, 'time\tstep\tload\tMB to be had\tmemory pressure\tthe most memory\n')
    for (let since; !this.done; await wait(SEEN / speed)) {
      const step = this.at
      const answered = await ask('sh', ['-c', 'sysctl -n vm.loadavg; echo "pressure $(sysctl -n kern.memorystatus_vm_pressure_level)"; vm_stat; ps -Ao rss,comm'])
      const said = text(log), pressure = Number(/^pressure (\d+)$/m.exec(said)?.[1]) || undefined
      const load = /^\{ ([\d.]+) /m.exec(said)?.[1] ?? 'unknown'
      const most = [...said.matchAll(/^ *(\d+) +(\/.*)$/gm)].map(([, kb, command]) => [Math.round(kb / 1024), basename(command)]).sort((a, b) => b[0] - a[0]).slice(0, 3).map(([mb, name]) => `${name} ${mb} MB`).join(', ')
      const row = [load, available(said) ?? 'unknown', pressure ?? 'unknown', most]
      appendFileSync(`${file}.tsv`, `${new Date().toTimeString().slice(0, 8)}\t${step}\t${row.join('\t')}\n`)
      // In the log too, which GitHub has as it is said: an upload comes after, and a Mac that is lost makes none.
      say(`${this.size}: in '${step}', load ${row[0]}, ${row[1]} MB to be had, memory pressure ${row[2]}; ${most}`)
      since = pressure === CRITICAL || answered === 'no answer' ? since ?? now() : undefined
      if (since !== undefined && now() - since >= SPENT_SECONDS) {
        // First of all, so that the Mac can answer what comes after.
        await this.kill()
        this.spent = true
        return
      }
      if (this.udid && !this.done && await ask('xcrun', ['simctl', 'io', this.udid, 'screenshot', `${file}.part.png`]) === 0 && existsSync(`${file}.part.png`)) {
        renameSync(`${file}.part.png`, `${file}.png`)
        this.seen = { at: now(), step, file: `${basename(file)}.png` }
      }
    }
  }

  /// Ends the Simulator by its processes, and asks nothing of simctl, which answers nothing once the Mac is overloaded.
  async kill() {
    if (!this.udid) return
    const said = await new Promise(done => execFile('ps', ['-Ao', 'pid,ppid,command'], { timeout: 10000, maxBuffer: 1 << 24 }, (_, said) => done(said ?? '')))
    const found = processesOf(said, this.udid)
    for (const pid of found) try { process.kill(pid, 'SIGKILL') } catch {}
    say(`${this.size}: the Simulator was ended by its ${found.length} processes`)
  }

  async state(why, name) {
    const file = join(this.set.out, name)
    const ask = async (name, command, args) => {
      const log = `${file}.${name}`, began = now()
      const limit = this.set.limits.state
      const ended = await run(command, args, { log, over: () => now() - began >= limit && `no answer in ${limit} s` }).then(code => code === 0 ? '' : `exit ${code}`, error => error.message)
      return { said: text(log).trim(), ended }
    }
    const [listed, jobs, shot, processes, mac] = await Promise.all([
      ask('list', 'xcrun', ['simctl', 'list', 'devices', '-j']),
      this.udid ? ask('jobs', 'xcrun', ['simctl', 'spawn', this.udid, 'launchctl', 'list']) : { said: '', ended: 'no Simulator yet' },
      this.udid ? ask('shot', 'xcrun', ['simctl', 'io', this.udid, 'screenshot', `${file}.png`]) : { said: '', ended: 'no Simulator yet' },
      ask('ps', 'ps', ['-Ao', 'pcpu,rss,comm']),
      this.mac(),
    ])
    let device = listed.ended
    try { device = Object.values(JSON.parse(listed.said).devices).flat().find(d => d.udid === this.udid)?.state ?? 'not listed' } catch {}
    const running = jobs.ended || jobs.said.split('\n').filter(line => line.includes('dev.farcooler')).join('; ') || 'neither the app nor its UI test'
    const busiest = processes.said.split('\n').slice(1).sort((a, b) => parseFloat(b) - parseFloat(a)).slice(0, 8)
    const lines = [
      `Simulator: ${device}`,
      `running on it: ${running}`,
      `its screen: ${shot.ended || `${basename(file)}.png`}`,
      ...this.seen ? [`seen ${Math.round(now() - this.seen.at)} s before, in '${this.seen.step}': ${this.seen.file}`] : SEEN ? ['seen before: nothing'] : [],
      `the Mac: ${mac.words}`,
    ]
    writeFileSync(`${file}.txt`, [`${this.size}: ${why}`, ...lines, 'busiest (% CPU, KB, name):', ...busiest, processes.ended, ''].join('\n'))
    for (const line of lines) say(`${this.size}:   ${line}`)
  }

  /// Finds, boots and fills the Simulator.
  async up() {
    // The device whose name matches, on the newest runtime that this Xcode's SDK covers, since the image has later
    // ones too, then on any; one is made when the image has none booted or listed.
    const sdk = (await this.step('find the SDK', ['--sdk', 'iphonesimulator', '--show-sdk-version'])).trim().split('\n').at(-1).split('.').map(Number)
    const began = now(), log = join(this.set.out, `${this.size}-list.json`)
    writeFileSync(log, '')
    this.begins('find')
    const code = await run('xcrun', ['simctl', 'list', '-j'], { log, over: () => this.over('find', began) })
    this.took('find', began)
    if (code !== 0) throw new Error(`find failed (${code})`)
    const listed = text(log)
    const { devices, devicetypes, runtimes } = JSON.parse(listed.slice(listed.indexOf('{')))
    const match = NAMES[this.size]
    const later = key => { const [major, minor = 0] = key.match(/iOS-(.*)$/)[1].split('-').map(Number); return (major - sdk[0] || minor - (sdk[1] ?? 0)) > 0 }
    const newest = Object.entries(devices).filter(([key]) => key.includes('iOS')).sort(([a], [b]) => later(a) - later(b) || b.localeCompare(a, 'en', { numeric: true })).flatMap(([, all]) => all)
    this.udid = newest.find(d => d.isAvailable && match.test(d.name))?.udid
    if (!this.udid) {
      const type = devicetypes.filter(d => match.test(d.name)).at(-1)
      const runtime = runtimes.filter(r => r.isAvailable && r.identifier.includes('iOS')).at(-1)
      if (!type || !runtime) throw new Error(`no ${this.size} Simulator`)
      this.udid = (await this.step('find or make one', ['simctl', 'create', type.name, type.identifier, runtime.identifier])).trim().split('\n').at(-1)
    }
    // -b boots one that isn't up, and says in the log what the boot is at.
    await this.step('boot', ['simctl', 'bootstatus', this.udid, '-b'])
    await this.hush()
    for (const tries of [2, 1]) {
      await this.settle(tries)
      try {
        await this.step('install', ['simctl', 'install', this.udid, this.set.app])
        this.installed = true
        return
      } catch (error) {
        if (tries === 1 || error instanceof OutOfTime) throw error
        await this.caught(error, true, (await this.mac()).busy.length > 0)
      }
    }
  }

  /// Does what the UI test asks for, and says `ok` or why not. Its command ends before the test's own wait would.
  async asked(what) {
    if (what.startsWith('said ')) return this.heard(what.slice(5))
    const [verb, how] = what.split(' '), began = now(), log = join(this.set.out, `${this.size}-asked.log`)
    const pose = ['simctl', 'spawn', this.udid, this.set.pose]
    const to = how === 'closed' ? 0 : how === 'bent' ? 100 : 180
    const args = verb === 'quit' ? ['simctl', 'terminate', this.udid, APP]
      : verb === 'look' ? ['simctl', 'ui', this.udid, 'appearance', how]
      // From where it was left, and at first from the other end: a hinge that doesn't move changes no display.
      : verb === 'fold' ? [...pose, 'fold', String(this.hinge ?? 180 - to), String(to)] : [...pose, 'hold', how]
    const code = await run('xcrun', args, { log, over: () => now() - began >= this.limit(what) * 0.8 && 'no answer' }).catch(error => error.message)
    if (verb === 'fold') this.hinge = code === 0 ? to : undefined
    if (code === 0) return 'ok'
    say(`${this.size}: '${what}' failed (${code}): ${text(log).trim().split('\n').at(-1)}`)
    return `failed ${code}`
  }

  /// Runs tests of FrameTests.swift, each step they name inside its limit, and gives how they ended: `passed`, `failed`,
  /// or `not begun`. Their log is `<size>-<part>.log`. With `retry`, a step stuck while the Mac is over its load ends them
  /// as `again`, once the Mac is usable or the wait has had the time that another try leaves it.
  async tests(part, names, env, end = this.end, retry = false) {
    const log = join(this.set.out, `${this.size}-${part}.log`), steps = join(this.set.out, `${this.size}-${part}.steps`)
    writeFileSync(log, '')
    writeFileSync(steps, '')
    writeFileSync(`${steps}.answers`, '')
    let how = 'failed'
    let at = 'start', began = now(), seen = 0
    this.begins(at)
    // Asked every five seconds, and never waited for.
    let most, asking = false, next = 0, hog
    const weigh = () => {
      if (asking || Date.now() < next) return
      asking = true
      next = Date.now() + 5000
      execFile('ps', ['-Ao', 'pid,rss,comm'], { timeout: 4000, maxBuffer: 1 << 24 }, (_, said) => {
        asking = false
        const found = biggest(said ?? '', basename(this.set.app))
        if (!found) return
        if (!(most?.mb >= found.mb)) most = { ...found, at }
        if (found.mb <= MOST_MB || hog) return
        hog = new Error(`TOO BIG: in '${at}' ${found.who} had ${found.mb} MB of memory, and was ended`)
        try { process.kill(found.pid, 'SIGKILL') } catch {}
      })
    }
    const follow = () => {
      weigh()
      if (hog) return hog
      const lines = text(steps).split('\n').slice(0, -1)
      for (const line of lines.slice(seen)) {
        this.took(at, began)
        at = line
        began = now()
        this.begins(at)
        if (/^(quit$|(fold|hold|look|said) )/.test(line)) void this.asked(line).then(answer => appendFileSync(`${steps}.answers`, `${answer}\n`))
      }
      seen = lines.length
      if (now() >= end - CLOSING && end < this.end) return new OutOfTime(`in '${at}': this check has ${this.set.turning} s`)
      return this.over(at, began)
    }
    try {
      const code = await run('xcodebuild', ['test-without-building', '-xctestrun', this.set.tests, '-destination', `id=${this.udid}`, ...names.map(name => `-only-testing:Frame/FrameTests/${name}`)], {
        log,
        // xcodebuild hands the test each TEST_RUNNER_ variable, without the prefix.
        env: Object.fromEntries(Object.entries({ FC_OUT: this.set.out, FC_SIZE: this.size, FC_PART: part, FC_STEPS: steps, ...env }).map(([name, value]) => [`TEST_RUNNER_${name}`, value])),
        over: follow,
      })
      follow()
      this.took(at, began)
      how = code === 0 ? 'passed' : seen ? 'failed' : 'not begun'
      if (code !== 0) this.fail(`${part}: the UI test failed (${code})\n${text(log).split('\n').slice(-30).join('\n')}`)
    } catch (error) {
      if (!seen) how = 'not begun'
      const spare = () => this.end - CLOSING - WALK_SECONDS - now()
      const busy = retry && error instanceof Stuck && !this.spent && spare() > 0 && (await this.mac()).busy.length > 0
      await this.caught(error, busy, busy)
      // What is left of the test would go on turning the device.
      await Promise.all([RUNNER, APP].map(id => this.quietly(['simctl', 'terminate', this.udid, id], 5)))
      if (busy) {
        renameSync(log, join(this.set.out, `${this.size}-${part}-busy.log`))
        await this.usable(Math.min(this.set.limits.settle, spare()))
        return 'again'
      }
    }
    if (most) say(`${this.size}: ${part}: ${most.who} had ${most.mb} MB of memory at most, in '${most.at}'`)
    for (const line of text(log).split('\n')) if (/^shot |^not taken|^kept |^not kept|^turned to |^the box grows|error: |Test Case .*(passed|failed)/.test(line)) console.log(line)
    return how
  }

  /// A step of the closing, in the time kept for it: said when it gets no answer, and nothing more. Whether it got one.
  async quietly(args, most = this.set.limits.stop) {
    const began = now()
    const limit = Math.min(most, Math.max(5, this.end - began))
    return await run('xcrun', args, { log: join(this.set.out, `${this.size}-stop.log`), over: () => now() - began >= limit && `${args[1]} passed ${Math.round(limit)} s` })
      .then(() => true, error => { say(`${this.size}: ${error.message}`); return false })
  }

  /// Every picture of the size. A test that fails or hangs loses the picture it was at and the other look of it, or the
  /// screen when it got none of that, and another test takes the rest (ov-2230).
  async pictures() {
    await this.up()
    let left = shotsOf(this.size), idle = 0
    for (let part = 1; left.length; part++) {
      if (this.late) return this.fail(`NOT TAKEN: its time was up before ${left.length} of its pictures`)
      const how = await this.tests(`pictures-${part}`, ['testPictures'], { FC_SHOTS: left.join() })
      if (how === 'passed') return
      if (how === 'not begun' && ++idle > 1) return
      if (how === 'not begun') continue
      const [screen, pose] = left.find(shot => !this.has(shot))?.split('/') ?? []
      const some = left.some(shot => shot.startsWith(`${screen}/`) && this.has(shot))
      left = left.filter(shot => !this.has(shot) && !shot.startsWith(some ? `${screen}/${pose}/` : `${screen}/`))
    }
  }

  has(shot) { return existsSync(join(this.set.out, fileOf(this.size, shot))) }

  async turning() {
    await this.up()
    await this.tests('turning', ['testTurningKeepsThePlace', 'testTurningKeepsWhatIsTyped'], {}, Math.min(this.end, now() + this.set.turning))
    // By itself, so that neither takes the other's time (ov-2313).
    await this.tests('growing', ['testTheBoxGrows'], {}, Math.min(this.end, now() + this.set.turning))
  }

  /// The trial's walk, with one bar, the one we would ship, and with both. A walk that fails keeps what it had seen.
  async split() {
    const server = spawn(process.execPath, [join(import.meta.dirname, '../local/server.mjs'), '--port', String(PORT)], { stdio: 'ignore' })
    try {
      for (let tries = 40; !await notes(); tries--) {
        if (!tries) throw new Error(`nothing answers on ${PORT}`)
        await wait(0.25)
      }
      await this.up()
      for (const bars of this.set.bars) {
        if (bars === 'boot') { await this.opened(); continue }
        if (this.late) return this.fail(`NOT WALKED: its time was up before '${bars}'`)
        let walk
        for (let retry = true; ; retry = false) {
          walk = this.walk = { bars, from: (await notes())?.length ?? 0, steps: [] }
          if (await this.tests(`split-${bars}`, ['testSplitView'], { FC_SPLIT: bars }, this.end, retry) !== 'again') break
        }
        if (!SHIPPED.has(bars)) for (const why of lacks(walk.steps, SPLIT_SEEN)) this.fail(`split ${bars}: ${why}`)
        const typed = text(join(this.set.out, `${this.size}-split-${bars}.log`)).split('\n').filter(line => /^(typed|not taken)[ :]/.test(line))
        appendFileSync(join(this.set.out, 'split.md'), `## ${this.size}, ${{ app: 'the app', system: 'the app, on the system\'s columns', both: 'both bars' }[bars] ?? 'one bar'}\n\n${splitTable(walk.steps.filter(({ said }) => said))}\n\n${typed.map(line => `- ${line}\n`).join('')}\n`)
      }
    } finally {
      server.kill()
    }
  }

  /// The app opened by simctl alone, and a picture: whether the Mac bears the Simulator and the app, before XCTest is tried.
  async opened() {
    await this.step('launch by simctl', ['simctl', 'launch', this.udid, APP, '-fcRun', 'board'])
    await wait(Math.min(20, this.set.limits.launch) / speed)
    const name = `split-${this.size}-boot.png`
    await this.step('picture of the app', ['simctl', 'io', this.udid, 'screenshot', join(this.set.out, name)])
    appendFileSync(join(this.set.out, 'split.md'), `## ${this.size}, opened with no UI test\n\n- its picture is ${name}\n\n`)
  }

  /// What the columns and UIKit last said, kept as a step of the walk. From the log and not the screen, where the chat's
  /// modal hides it. A step with no answer fails the run, and the walk goes on.
  async heard(step) {
    const { bars, from, steps } = this.walk
    // The app as it ships has nothing of the trial's to say what it did: the pictures do.
    if (SHIPPED.has(bars)) { steps.push({ step }); return 'ok' }
    let said
    for (const end = now() + this.limit('said') / 2; ; await wait(0.25)) {
      said = (await notes())?.slice(from).filter(note => note.what === 'split' && note.said?.bars === bars).at(-1)?.said
      if (said?.native?.window || now() >= end) break
    }
    steps.push({ step, said })
    // Kept and printed now: a run that is cut off has both up to here.
    writeFileSync(join(this.set.out, `${this.size}-split-${bars}.json`), JSON.stringify(steps, null, 2))
    if (said) say(`${this.size}: ${splitTable([{ step, said }]).split('\n')[2]}`)
    if (said?.native?.window) return 'ok'
    this.fail(`split ${bars}, ${step}: ${said ? 'UIKit' : 'the columns'} said nothing`)
    return 'nothing said'
  }

  /// Whether its Simulator is left for the next walk (FC_KEEP).
  get kept() { return process.env.FC_KEEP === 'sound' ? Boolean(this.installed && !this.stopped) : Boolean(process.env.FC_KEEP) }

  async down() {
    if (this.udid && !this.spent && !await this.quietly(['simctl', 'shutdown', this.udid]) && SEEN) await this.kill()
  }

  /// How many pictures there are, each the way up that its name says.
  async count() {
    const shots = readdirSync(this.set.out).filter(name => name.startsWith(`ios-${this.size}-`) && name.endsWith('.png'))
    // A picture that is upright still was drawn by the device's own edges: turned so the app is.
    const log = join(this.set.out, `${this.size}-straighten.log`)
    for (const name of shots.filter(name => name.includes('-side-'))) {
      const file = join(this.set.out, name), began = now()
      const sips = args => run('sips', [...args, file], { log, over: () => now() - began >= this.set.limits.straighten && 'sips hung' })
      try {
        writeFileSync(log, '')
        await sips(['-g', 'pixelWidth', '-g', 'pixelHeight'])
        const [wide, tall] = [...text(log).matchAll(/pixel\w+: (\d+)/g)].map(found => Number(found[1]))
        if (wide <= tall) await sips(['-r', '270'])
      } catch (error) {
        this.fail(`${name} is as it was drawn: ${error.message}`)
        break
      }
    }
    const all = shotsOf(this.size), missing = all.filter(shot => !this.has(shot))
    if (!missing.length) say(`${this.size}: ${all.length} of ${all.length} pictures`)
    else this.fail(`${all.length - missing.length} of ${all.length} pictures; missing: ${missing.join(' ')}`)
  }
}

async function main([mode, app, tests, out, ...sizes]) {
  mkdirSync(out, { recursive: true })
  const products = resolve(tests, 'Build/Products')
  const limits = { ...LIMITS, ...Object.fromEntries((process.env.FC_LIMITS ?? '').split(',').filter(Boolean).map(pair => pair.split('=')).map(([name, seconds]) => [name, Number(seconds)])) }
  const set = {
    limits,
    turning: TURNING_SECONDS,
    app,
    pose: join(products, 'duo-pose'),
    out: resolve(out), // the test writes there from inside the Simulator
    tests: join(products, readdirSync(products).find(name => name.endsWith('.xctestrun'))),
  }
  const bars = (process.env.FC_BARS || 'one,both').split(',')
  if (bars.some(each => !['boot', 'app', 'system', 'one', 'both'].includes(each))) { console.error(`no bars ${bars}`); return 64 }
  set.bars = bars
  // What comes after the install: the pictures or a walk, or for `boot` a launch, the wait for it to draw, and one picture.
  set.after = mode === 'split' && bars.join() === 'boot' ? limits.launch + 20 + limits.picture : PICTURES_SECONDS
  const started = Number(process.env.FC_SET_STARTED) || now()
  if (!sizes.length) sizes = Object.keys(DONE_BY)
  for (const size of sizes) if (!DONE_BY[size]) { console.error(`no size ${size}`); return 64 }

  let failed = false
  for (const size of sizes) {
    const work = new Size(size, set, mode === 'split' ? now() + (Number(process.env.FC_SECONDS) || SPLIT_SECONDS) : started + (mode === 'shoot' ? DONE_BY[size] : SET_SECONDS))
    const left = work.end - CLOSING - now()
    if (left <= 0) work.fail(mode === 'shoot' ? 'NOT TAKEN: its time was up before it began' : 'NOT CHECKED: no time was left to turn it')
    else {
      say(`${size}: ${{ shoot: 'pictures', split: 'the split view' }[mode] ?? 'turning'}, ${Math.round(left)} s left`)
      if (SEEN) work.watch().catch(error => say(`${size}: no more looks at it: ${error.message}`))
      try { await (mode === 'shoot' ? work.pictures() : mode === 'split' ? work.split() : work.turning()) } catch (error) { await work.caught(error) }
      if (!work.kept) await work.down()
      work.done = true
      if (mode === 'shoot') await work.count()
    }
    failed ||= work.failed
  }
  return failed ? 1 : 0
}

// Not waiting for a command that could not be ended.
if (import.meta.main) process.exit(await main(process.argv.slice(2)))
