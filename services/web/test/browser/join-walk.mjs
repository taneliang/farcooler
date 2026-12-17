// Joining a runner, and approving and removing a second browser, with no native
// app anywhere (ov-1490). `joinWalk` is the join journey's, `revokeWalk` the
// device journey's; both start with the first of these:
//
// - a new browser on an account with runners opens on Open Your Runners; Add a
//   New Runner's command, run as `farcooler join` in the real runner's
//   terminal, adds the runner, which appears without a reload with its
//   workspaces. The runner lets the browser in only after They Match;
// - a runner the account has but this browser can't open is listed, with Set
//   Up to its own screen;
// - each wrong way (ov-1907): `runner connect` on a runner already in the
//   account, its code typed at /connect anyway, Add a New Runner for it again,
//   and the command run on another computer than the one chosen;
// - a second browser, on its own profile and passkey, is approved by the
//   first (its code pasted there), with both screens showing one code;
// - the first removes the second, which loses its connection at once and can't
//   sign in again; the runner's audit log holds each approval and removal;
// - with every enrolled browser gone, a third gets back in with the same
//   command, run at the runner's terminal.
//
// The relay is stubbed here, as far as the page and the CLI can tell; its own
// rules are services/relay/test/join.test.ts's. Everything else is real: the
// wasm, the CLI, the daemon, and an sshd running the forced command the fence
// writes.

import { execFile, execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { device, freshBrowser, makePasskey, me, origin, runner, session, shoot, statusSays, workdayCli } from './app-host.mjs'
import { connectIfAsked } from './walk-parts.mjs'
import { runCommand, spaceOptions } from './frame-steps.mjs'

const assert = (ok, message) => {
  if (!ok) throw new Error(message)
}
const wait = { timeout: 60_000 }
const code = async (page, id = '#compare-code') => (await page.textContent(id)).replace(/\s/g, '')

/// What both walks do, on one runner and one first browser.
function joining(stub) {
  const env = { ...process.env, FARCOOLER_HOME: runner.runtime, USER: me }
  const keys = join(runner.dir, '.ssh', 'authorized_keys')
  const lines = () => (existsSync(keys) ? readFileSync(keys, 'utf8').split('\n').filter(l => l.includes('--client ')) : [])
  const shot = (page, name, focus) => shoot(page, `join-${name}`, focus)
  /// A new browser on an account whose passkey signed its runners' pins
  /// (ov-1597): it opens on Reconnect, which proves the statement reached the
  /// relay. This browser's authenticator doesn't hold that passkey, so it
  /// takes Make a New Passkey instead.
  const newPasskey = async (page, toDevice) => {
    await statusSays(page, 'Reconnect with your passkey', 30_000).catch(() => {
      throw new Error('a new browser didn’t offer Reconnect, so the first browser’s pin statement never reached the relay')
    })
    await page.click('#status-cancel')
    await makePasskey(page, toDevice)
  }
  /// On the screen without scrolling to it by hand.
  const onScreen = async (page, selector) => {
    await page.waitForFunction(selector => {
      const box = document.querySelector(selector)?.getBoundingClientRect()
      return box && box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight
    }, selector, { timeout: 5_000 }).catch(() => {
      throw new Error(`${selector} is off a phone’s screen`)
    })
  }
  /// The page's width never grows past the window's.
  const fits = async (page, name) => {
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 844 })
      await page.waitForTimeout(150)
      // The shell scrolls inside itself, so its own scrollers are measured too.
      const over = await page.evaluate(() => [document.documentElement.scrollWidth, ...[...document.querySelectorAll('dialog[open], .g-shell, .page, .page-body, #side-unenrolled')].filter(e => e.checkVisibility()).map(e => e.scrollWidth - e.clientWidth)])
      assert(over[0] <= width && over.slice(1).every(n => n <= 0), `${name} is wider than ${width}px: ${over}`)
    }
    await page.setViewportSize({ width: 1280, height: 800 })
  }

  /// `farcooler join` in the runner's terminal, answering yes, and what it says.
  function joinAt(joinCode, label) {
    const run = spawn(workdayCli, ['join', joinCode, '--relay', stub.relay, '--host-key', join(runner.dir, 'host.pub'), '--label', label, '--user', me], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    const heard = { said: '' }
    run.stderr.on('data', d => (heard.said += d))
    run.stdout.on('data', d => (heard.said += d))
    const exited = once(run, 'exit')
    run.stdin.end('yes\n')
    return { run, heard, exited, stop: () => run.exitCode === null && run.kill('SIGKILL') }
  }

  /// The command on the door `page` shows.
  async function commandOn(page) {
    await page.waitForSelector('#door:not([hidden])', wait)
    await page.locator('#join-command').filter({ hasText: / join / }).waitFor(wait)
    const command = (await page.textContent('#join-command')).trim()
    const [name, verb, joinCode, ...rest] = command.split(' ')
    assert(/^farcooler(-canary)?$/.test(name) && verb === 'join' && joinCode && rest.length === 0, `the door shows ${command.slice(0, 60)}`)
    return joinCode
  }

  /// The door on `page`: its command, run in the runner's terminal, then the
  /// code both show. `done` is what the terminal must end with.
  async function addByCommand(page, label, capture, done = /Done\./) {
    const joinCode = await commandOn(page)
    if (capture) {
      await fits(page, 'the command screen')
      await shot(page, capture)
    }
    const { run, heard, exited, stop } = joinAt(joinCode, label)
    const had = lines().length
    try {
      await page.waitForSelector('#compare:not([hidden])', wait).catch(e => {
        throw new Error(`no code on screen; farcooler join ${run.exitCode === null ? 'is still running' : `ended ${run.exitCode}`}: ${heard.said.replaceAll('\n', ' ').slice(-600)}; page note: ${e.message.split('\n')[0]}`)
      })
      const fingerprint = /The browser's passkey: (SHA256:\S+)/.exec(heard.said)?.[1]
      assert(fingerprint && (await page.textContent('#join-fingerprint')).includes(fingerprint), `the terminal and the page show one passkey (${fingerprint})`)
      const shown = /Check that it's (\S+),/.exec(heard.said)?.[1]
      assert(shown && (await code(page)) === shown, `the terminal says ${shown}, the page ${await code(page)}`)
      assert((await page.textContent('#compare-title')).includes('terminal'), 'the compare screen names the terminal')
      if (capture) await shot(page, `${capture}-compare`)
      // The relay has recorded nothing new, over more than one of the
      // command's polls: an earlier join's lines are already there.
      const before = stub.audit.length
      await new Promise(r => setTimeout(r, 4000))
      assert(run.exitCode === null && stub.audit.length === before, `the command waits for the approval: exit ${run.exitCode}, the relay saw ${stub.audit.slice(before)}`)
      assert(lines().length === had, 'the runner wrote no key before They Match')
      await page.click('#compare-yes')
      const [status] = await exited
      assert(status === 0 && done.test(heard.said), `farcooler join ended ${status}: ${heard.said.replaceAll('\n', ' ').slice(-400)}`)
      assert(stub.audit.slice(before).join() === 'runner.join_approved,runner.registered', `the relay saw ${stub.audit.slice(before)}`)
    } finally {
      stop()
    }
  }

  async function open(page, label, capture) {
    // Straight in when this browser still has the login (ov-1898).
    await connectIfAsked(page, wait.timeout)
    // The runner's terminals reached the sidebar: an agent's row, or the one Lost Terminals line for a runner whose
    // only terminal is lost (studio's), as lost terminals are not agents (ov-1778).
    await page.waitForSelector('.g-sidebar .g-agent, .g-sidebar [data-stop="lost"]', wait)
    await page.locator('#runner-health').filter({ hasText: /^Connected directly$/ }).waitFor({ ...wait, state: 'attached' })
    await page.waitForFunction(() => document.querySelector('.g-shell')?.dataset.workspace, null, wait)
    if (capture) await shot(page, capture)
  }

  /// A new account's first browser: the account's runners are the first screen,
  /// and Add a New Runner's command adds studio.
  async function firstRunner(capture) {
    const a = session.page
    await a.goto(origin)
    await makePasskey(a, false)
    assert((await device(a)).runners === undefined, 'a new browser has no runners')
    await a.evaluate(() => (window.__sameDocument = true))
    await a.locator('#runners:not([hidden]) #unenrolled').filter({ hasText: 'build-box' }).waitFor(wait)
    if (capture) await shot(a, 'runners')
    await a.click('#runners-add-new')
    await a.locator('#door-guard:not([hidden])').filter({ hasText: 'build-box' }).waitFor(wait)
    await addByCommand(a, 'studio', capture && 'first')
    await a.locator('#status-title, #status').filter({ hasText: 'studio is in your account and opens here' }).first().waitFor(wait)
    assert(lines().length === 1, `the runner has ${lines().length} device lines`)
    await open(a, 'studio', capture && 'runner-added')
    assert(await a.evaluate(() => window.__sameDocument === true), 'the runner appeared without a reload')
    assert((await spaceOptions(a)).length, 'the workspaces are in the palette')
    console.log('join: a new browser’s first screen listed the account’s runners, and Add a New Runner added one and its workspaces with no reload')
    return a
  }

  return { env, lines, shot, newPasskey, onScreen, fits, joinAt, commandOn, addByCommand, open, firstRunner }
}

/// Join a runner: the first browser adds one, and is told of the one it can't open.
export async function joinWalk(stub) {
  const { env, lines, shot, fits, joinAt, commandOn, addByCommand, open, firstRunner } = joining(stub)
  const a = await firstRunner(true)

  // The account's other runner is listed in the runner's sheet, from the runner at the sidebar's foot (ov-1778),
  // with the step to add it.
  await a.locator('[data-stop="runner"]').click()
  await a.locator('#side-unenrolled:not([hidden])').filter({ hasText: 'build-box' }).waitFor(wait)
  assert(!(await a.textContent('#side-unenrolled')).includes('studio'), 'a runner this browser opens isn’t listed')
  await fits(a, 'the work screen')
  // On a phone the sheet keeps the list in reach.
  await a.setViewportSize({ width: 320, height: 640 })
  await a.getByRole('button', { name: 'Set Up build-box' }).waitFor({ state: 'visible', ...wait })
  await fits(a, 'the work screen, unfolded')
  const heading = await a.locator('#side-unenrolled .meta').boundingBox()
  assert(heading && heading.height > 4, 'a phone says these runners aren’t set up in this browser')
  await shot(a, 'unenrolled-sidebar')
  await a.getByRole('button', { name: 'Set Up build-box' }).click()
  // Set Up opens that runner's own screen, and the sheet gets out of its way.
  await a.locator('#runner-sheet').waitFor({ state: 'hidden', ...wait })
  await a.locator('#door-title').filter({ hasText: 'Let This Browser Into build-box' }).waitFor(wait)
  await commandOn(a)
  await fits(a, 'Let This Browser Into')
  await shot(a, 'let-in')
  console.log('join: a runner the account has and this browser can’t open was listed, with Set Up to its own screen')

  // Wrong way: build-box chosen, its command run on studio. Said before any
  // code, and nothing is written.
  const before = lines().length
  const wrong = joinAt(await commandOn(a), 'studio')
  try {
    await statusSays(a, 'This is studio, not build-box', wait.timeout)
    await shot(a, 'other-computer')
    await a.click('#status-action')
    await a.locator('#door-title').filter({ hasText: 'Let This Browser Into build-box' }).waitFor(wait)
    await new Promise(r => setTimeout(r, 2500))
    assert(lines().length === before && wrong.run.exitCode === null, `the other computer let nothing in: ${lines().length} lines, exit ${wrong.run.exitCode}`)
  } finally {
    wrong.stop()
  }
  console.log('join: a command run on another computer than the one chosen was said before any code, and wrote no key')

  // Wrong way: `runner connect` on a runner already in the account stops
  // before any code.
  const connect = ['runner', 'connect', '--relay', stub.relay, '--name', 'studio']
  // Not execFileSync: the stub the command asks runs in this process.
  const { stdout: stopped } = await promisify(execFile)(workdayCli, connect, { env, timeout: wait.timeout })
  assert(stopped.includes('studio is already in owner@example.com\'s account, so there\'s nothing to connect.') && !stopped.includes('BCDF'), `runner connect said ${stopped}`)

  // Wrong way: its code typed at /connect all the same (--again, or an older CLI).
  const again = spawn(workdayCli, [...connect, '--again'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    let said = ''
    again.stderr.on('data', d => (said += d))
    again.stdout.on('data', d => (said += d))
    for (let i = 0; i < 200 && !said.includes('BCDF-GHJK'); i++) await new Promise(r => setTimeout(r, 100))
    assert(said.includes('BCDF-GHJK'), `runner connect --again shows a code: ${said}`)
    await a.goto(`${origin}/connect`)
    await a.locator('#connect-code').fill('BCDF-GHJK', wait)
    await a.click('#connect-look')
    await a.locator('#connect-already:not([hidden])').filter({ hasText: 'studio Is Already in Your Account' }).waitFor(wait)
    await shot(a, 'already-connected')
  } finally {
    again.kill('SIGKILL')
  }
  // Open studio in This Browser: it already can, so this goes straight there.
  await a.click('#connect-open')
  await open(a, 'studio')
  console.log('join: runner connect on a listed runner stopped with no code, and its code typed anyway led to opening it')

  // Wrong way: Add a New Runner for one that's already there. It lets the
  // browser in and adds nothing twice.
  await runCommand(a, 'Add a New Runner')
  await a.locator('#door-guard:not([hidden])').filter({ hasText: 'studio' }).waitFor(wait)
  await shot(a, 'add-new-listed')
  await addByCommand(a, 'studio', null, /studio was already in your account, so nothing was added twice\./)
  await a.locator('#status').filter({ hasText: 'studio opens in this browser now' }).waitFor(wait)
  assert(stub.runners.filter(r => r.name === 'studio').length === 1, 'studio is listed once')
  await open(a, 'studio')
  console.log('join: Add a New Runner for a listed runner let the browser in and added nothing twice')
}

/// Enrol and revoke a device: the first browser approves a second, then removes it.
export async function revokeWalk(stub) {
  const { env, lines, shot, newPasskey, onScreen, fits, addByCommand, open, firstRunner } = joining(stub)
  const a = await firstRunner(false)

  // 1. A second browser, approved by the first with no app.
  const second = await freshBrowser()
  const b = second.page
  await b.goto(origin)
  await newPasskey(b, true)
  const offer = await b.locator('#cli-offer').inputValue()
  await fits(b, 'Approve From Another Device')
  await shot(b, 'approve-new-device')
  const bPasskey = (await b.textContent('#offer-fingerprint')).split(': ')[1]

  await runCommand(a, 'Devices')
  const sheet = a.locator('#devices')
  await sheet.locator('#devices-list li').first().waitFor(wait)
  await fits(a, 'Devices')
  await shot(a, 'devices')
  // This browser's own code is refused, before any passkey prompt.
  await sheet.locator('#device-code').fill('{"not":"a code"}')
  await sheet.locator('#device-check').click()
  await sheet.locator('#device-result').filter({ hasText: /couldn’t be read|newer Far Cooler/ }).waitFor(wait)
  await sheet.locator('#device-code').fill(offer)
  // A phone must see what to compare, and then the code, as each appears.
  await a.setViewportSize({ width: 320, height: 640 })
  await sheet.locator('#device-check').click()
  await sheet.locator('#device-confirm:not([hidden])').waitFor(wait)
  await onScreen(a, '#device-fingerprint')
  await onScreen(a, '#device-approve')
  assert((await sheet.locator('#device-fingerprint').textContent()) === bPasskey, 'the approver shows the new browser’s passkey')
  await fits(a, 'the approval')
  await shot(a, 'approve-confirm', '#device-fingerprint')
  assert(lines().length === 1, 'nothing was added before Approve')
  await a.setViewportSize({ width: 320, height: 640 })
  await sheet.locator('#device-approve').click()
  await sheet.locator('#device-compare:not([hidden])').waitFor(wait)
  await onScreen(a, '#device-compare')
  await a.setViewportSize({ width: 1280, height: 800 })
  await b.waitForSelector('#compare:not([hidden])', wait)
  const [onA, onB] = [await code(a, '#device-compare'), await code(b)]
  assert(onA === onB, `the two screens show ${onA} and ${onB}`)
  await fits(b, 'the new browser’s code')
  await shot(b, 'approve-new-device-compare')
  await shot(a, 'approve-code', '#device-compare')
  assert(lines().length === 2, 'the runner holds the new browser’s line')
  await b.click('#compare-yes')
  await open(b, 'studio', 'approved-browser-open')
  console.log('join: a second browser was approved from the first, both showed one code, and it opened the runner')

  // 2. Removed, it loses access at once.
  await sheet.locator('#devices-close').click()
  await runCommand(a, 'Devices')
  await sheet.locator('#devices-list li').nth(1).waitFor(wait)
  await sheet.getByRole('button', { name: /^Remove / }).click()
  await fits(a, 'Remove')
  await shot(a, 'remove-confirm')
  const asked = Date.now()
  await sheet.getByRole('button', { name: /^Confirm Remove / }).click()
  await sheet.locator('#device-result').filter({ hasText: 'can no longer open studio' }).waitFor(wait)
  await b.locator('#runner-health').filter({ hasNotText: /^Connected/ }).waitFor({ timeout: 15_000, state: 'attached' })
  console.log(`join: the removed browser lost its connection ${Date.now() - asked} ms after Confirm Remove`)
  await shot(a, 'removed')
  assert(lines().length === 1, 'the removed browser’s line is gone')
  const reconnect = b.locator('#link-action:not([hidden])')
  await reconnect.waitFor(wait)
  await reconnect.click()
  await b.locator('#link-detail, #status-detail').filter({ hasText: /rejected|didn’t accept|removed|passkey|key/i }).first().waitFor(wait)
  assert(!(await b.textContent('#runner-health')).startsWith('Connected'), 'the removed browser can’t sign in again')
  await shot(b, 'removed-browser')

  // The runner's audit log holds each approval and removal.
  const events = () => execFileSync('sqlite3', [join(runner.runtime, 'farcooler.db'), "SELECT kind || ' ' || detail FROM people_events WHERE kind LIKE 'device_%' ORDER BY id"], { encoding: 'utf8' }).trim().split('\n')
  const logged = events()
  assert(logged.map(l => l.split(' ')[0]).join() === 'device_added,device_added,device_removed', `the audit log holds ${logged}`)
  console.log('join: the runner’s audit log holds both approvals and the removal')

  // 3. No enrolled browser left: back in from the runner's own terminal.
  await session.context.close()
  await second.context.close()
  const left = lines().map(l => /--client (\S+)/.exec(l)[1])
  for (const id of left) execFileSync(workdayCli, ['client', 'revoke', id], { env })
  assert(lines().length === 0, 'every enrolled browser is gone')
  const third = await freshBrowser()
  const c = third.page
  await c.goto(origin)
  await newPasskey(c, false)
  await c.getByRole('button', { name: 'Open studio in This Browser' }).click()
  await addByCommand(c, 'studio', 'recovery')
  await open(c, 'studio', 'recovered')
  assert(lines().length === 1, 'the recovering browser has the only line')
  console.log('join: with every enrolled browser gone, farcooler join at the runner’s terminal let a new one back in')
}
