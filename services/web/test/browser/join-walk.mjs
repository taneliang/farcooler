// Joining a runner, and approving and removing a second browser, with no native
// app anywhere (ov-1490). `joinWalk` is the join journey's, `revokeWalk` the
// device journey's; both start with the first of these:
//
// - a new browser's first screen is Add Runner; the one command it shows, run
//   as `farcooler join` in the real runner's terminal, adds the runner, which
//   appears without a reload with its workspaces;
// - a runner the account has but this browser can't open is listed, with the
//   step to set it up;
// - a second browser, on its own profile and passkey, is approved by the
//   first (its code pasted there), with both screens showing one code;
// - one passkey touch enrolls each browser's session key (ov-1899): a reload
//   and a new connection after it cost no touch, an expired or revoked key
//   costs one, and Settings lists each key and revokes one;
// - the first removes the second, which loses its connection at once and can't
//   sign in again; the runner's audit log holds each approval and removal;
// - with every enrolled browser gone, a third gets back in with the same
//   command, run at the runner's terminal.
//
// The relay is stubbed here, as far as the page and the CLI can tell; its own
// rules are services/relay/test/join.test.ts's. Everything else is real: the
// wasm, the CLI, the daemon, and an sshd running the forced command the fence
// writes.

import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { device, expireKey, freshBrowser, makePasskey, me, origin, runner, session, shoot, statusSays, touches, workdayCli } from './app-host.mjs'
import { connectIfAsked, signsInAlone } from './walk-parts.mjs'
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
  const all = () => (existsSync(keys) ? readFileSync(keys, 'utf8').split('\n').filter(l => l.includes('--client ')) : [])
  /// Each device's own line, and the session keys its browsers enrolled.
  const lines = () => all().filter(l => !l.includes('--session-key'))
  const sessionLines = () => all().filter(l => l.includes('--session-key'))
  /// Someone edits the runner's file: each line through `change`.
  const rewrite = change => writeFileSync(keys, readFileSync(keys, 'utf8').split('\n').map(change).join('\n'))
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

  /// Add Runner on `page`: its command, run in the runner's terminal, then the
  /// code both show.
  async function addByCommand(page, label, capture) {
    await page.waitForSelector('#runner-add:not([hidden])', wait)
    await page.locator('#join-command').filter({ hasText: / join / }).waitFor(wait)
    const command = (await page.textContent('#join-command')).trim()
    const [name, verb, joinCode, ...rest] = command.split(' ')
    assert(/^farcooler(-canary)?$/.test(name) && verb === 'join' && joinCode && rest.length === 0, `Add Runner shows ${command.slice(0, 60)}`)
    if (capture) {
      await fits(page, 'Add Runner')
      await shot(page, capture)
    }
    const run = spawn(workdayCli, [verb, joinCode, '--relay', stub.relay, '--host-key', join(runner.dir, 'host.pub'), '--label', label, '--user', me], { env, stdio: ['pipe', 'pipe', 'pipe'] })
    let said = ''
    run.stderr.on('data', d => (said += d))
    run.stdout.on('data', d => (said += d))
    const exited = once(run, 'exit')
    run.stdin.end('yes\n')
    try {
      await page.waitForSelector('#compare:not([hidden])', wait).catch(e => {
        throw new Error(`no code on screen; farcooler join ${run.exitCode === null ? 'is still running' : `ended ${run.exitCode}`}: ${said.replaceAll('\n', ' ').slice(-600)}; page note: ${e.message.split('\n')[0]}`)
      })
      const fingerprint = /The browser's passkey: (SHA256:\S+)/.exec(said)?.[1]
      assert(fingerprint && (await page.textContent('#join-fingerprint')).includes(fingerprint), `the terminal and the page show one passkey (${fingerprint})`)
      const shown = /Check that it's (\S+),/.exec(said)?.[1]
      assert(shown && (await code(page)) === shown, `the terminal says ${shown}, the page ${await code(page)}`)
      assert((await page.textContent('#compare-title')).includes('terminal'), 'the compare screen names the terminal')
      if (capture) await shot(page, `${capture}-compare`)
      // The relay has recorded nothing new, over more than one of the
      // command's polls: an earlier join's lines are already there.
      const before = stub.audit.length
      await new Promise(r => setTimeout(r, 4000))
      assert(run.exitCode === null && stub.audit.length === before, `the command waits for the approval: exit ${run.exitCode}, the relay saw ${stub.audit.slice(before)}`)
      await page.click('#compare-yes')
      const [status] = await exited
      assert(status === 0 && /Added\./.test(said), `farcooler join ended ${status}: ${said.replaceAll('\n', ' ').slice(-400)}`)
      assert(stub.audit.slice(before).join() === 'runner.join_approved,runner.registered', `the relay saw ${stub.audit.slice(before)}`)
    } finally {
      if (run.exitCode === null) run.kill('SIGKILL')
    }
  }

  async function open(page, label, capture) {
    // Straight in when this browser still has the login (ov-1898).
    await connectIfAsked(page, wait.timeout)
    await opened(page, capture)
  }

  /// The runner is open on `page`, however it was signed in to.
  async function opened(page, capture) {
    // The runner's terminals reached the sidebar: an agent's row, or the one Lost Terminals line for a runner whose
    // only terminal is lost (studio's), as lost terminals are not agents (ov-1778).
    await page.waitForSelector('.g-sidebar .g-agent, .g-sidebar [data-stop="lost"]', wait)
    await page.locator('#runner-health').filter({ hasText: /^Connected directly$/ }).waitFor({ ...wait, state: 'attached' })
    await page.waitForFunction(() => document.querySelector('.g-shell')?.dataset.workspace, null, wait)
    if (capture) await shot(page, capture)
  }

  /// A new account's first browser: Add Runner is the first screen, and its command adds studio.
  async function firstRunner(capture) {
    const a = session.page
    await a.goto(origin)
    await makePasskey(a, false)
    assert((await device(a)).runners === undefined, 'a new browser has no runners')
    await a.evaluate(() => (window.__sameDocument = true))
    await a.locator('#unenrolled:not([hidden])').filter({ hasText: 'build-box' }).waitFor(wait)
    await addByCommand(a, 'studio', capture && 'first')
    assert(lines().length === 1, `the runner has ${lines().length} device lines`)
    await open(a, 'studio', capture && 'runner-added')
    assert(await a.evaluate(() => window.__sameDocument === true), 'the runner appeared without a reload')
    assert((await spaceOptions(a)).length, 'the workspaces are in the palette')
    console.log('join: a new browser’s first screen was Add Runner, and farcooler join added the runner and its workspaces with no reload')
    return a
  }

  return { env, lines, sessionLines, rewrite, opened, shot, newPasskey, onScreen, fits, addByCommand, open, firstRunner }
}

/// Join a runner: the first browser adds one, and is told of the one it can't open.
export async function joinWalk(stub) {
  const { shot, fits, opened, firstRunner } = joining(stub)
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
  // Set Up opens Add Runner on the page, and the sheet gets out of its way.
  await a.locator('#runner-sheet').waitFor({ state: 'hidden', ...wait })
  await a.locator('#unenrolled:not([hidden])').filter({ hasText: 'build-box' }).waitFor(wait)
  await a.locator('#join-command').filter({ hasText: / join / }).waitFor(wait)
  assert((await a.textContent('#unenrolled')).includes('run the command in step 2'), 'the step to set it up is said')
  await fits(a, 'the not-set-up list')
  await shot(a, 'unenrolled-add-runner')
  await a.click('#join-back')
  // Back opens studio by itself: this browser's session key needs no click (ov-1899).
  await opened(a)
  console.log('join: a runner the account has and this browser can’t open was listed, with the step to set it up')
}

/// Wait for `met` to answer something true.
async function until(met, otherwise) {
  const deadline = Date.now() + 15_000
  while (!met()) {
    if (Date.now() > deadline) throw new Error(otherwise)
    await new Promise(r => setTimeout(r, 100))
  }
}

/// One touch, then none, until the key ends (ov-1899). `page` just signed in
/// to studio with its passkey.
async function sessionWalk(page, { sessionLines, rewrite, opened, open }) {
  await until(() => sessionLines().length === 1, 'the passkey’s login enrolled no session key')
  const [line] = sessionLines()
  const [, stamp] = /^restrict,expiry-time="(\d{14})Z",command="\S+ --stdio --client \S+ --scope control --session-key \S+" ecdsa-sha2-nistp256 /.exec(line) ?? []
  assert(stamp, `the session key’s line is ${line}`)
  const ends = Date.parse(stamp.replace(/(....)(..)(..)(..)(..)(..)/, '$1-$2-$3T$4:$5:$6Z'))
  const days = (ends - Date.now()) / 86_400_000
  assert(days > 6.9 && days <= 7, `the session key ends in ${days} days`)
  const kept = await page.evaluate(async () => {
    const db = await new Promise(r => (indexedDB.open('farcooler').onsuccess = e => r(e.target.result)))
    const all = await new Promise(r => (db.transaction('device').objectStore('device').getAll().onsuccess = e => r(e.target.result)))
    db.close()
    const { key } = all.find(d => d.key)
    return { extractable: key.extractable, type: key.type, exported: await crypto.subtle.exportKey('pkcs8', key).then(() => true, () => false) }
  })
  assert(kept.type === 'private' && !kept.extractable && !kept.exported, `the key this browser keeps is ${JSON.stringify(kept)}`)

  // A connection that dies, then a reload: no click, and no touch. The login is every tab's (ov-1898), so it is the
  // SharedWorker that makes the new one, signed with this tab's key.
  const start = touches
  const log = () => readFileSync(runner.log, 'utf8').split('Accepted publickey').length
  const byKey = () => readFileSync(runner.log, 'utf8').split('Accepted publickey').at(-1).includes(': ECDSA SHA256:')
  let logins = log()
  for (const socket of runner.sockets) socket.destroy()
  await until(() => log() > logins, 'the page made no new connection')
  await opened(page)
  assert(touches === start && byKey(), `a new connection cost ${touches - start} touches`)
  // Asleep, and awake on another network: the tab hides and goes offline, the connection dies under it, and it comes
  // back. Headless Chromium hides no page by itself, so the page is told, as sleep-part.mjs does.
  const visibility = state => page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
  await visibility('hidden')
  await page.context().setOffline(true)
  logins = log()
  for (const socket of runner.sockets) socket.destroy()
  await page.waitForTimeout(2_000)
  await page.context().setOffline(false)
  await visibility('visible')
  await until(() => log() > logins, 'the page made no new connection after sleeping')
  await opened(page)
  assert(touches === start && byKey(), `waking on another network cost ${touches - start} touches`)
  await page.reload()
  await opened(page)
  assert(touches === start, `a reload cost ${touches - start} touches`)
  // And as Safari loads a page, with no login kept for it: a new one each time.
  await signsInAlone(page)
  logins = log()
  await page.reload()
  await opened(page)
  assert(touches === start && log() > logins && byKey(), `a reload in a browser that keeps no login cost ${touches - start} touches`)
  assert(sessionLines().join() === line, 'a session key enrolled or renewed a key')
  console.log('join: a new connection, waking from sleep and a reload cost no touch')

  // Expired, as the runner sees it: sshd refuses the key, and the passkey is asked on the same connection.
  rewrite(l => l.replace(/expiry-time="\d{14}Z"/, 'expiry-time="20200101000000Z"'))
  await page.reload()
  await opened(page)
  assert(touches - start === 1, `a key the runner says expired cost ${touches - start} touches`)
  await until(() => sessionLines().length === 1 && !sessionLines()[0].includes('2020') && sessionLines()[0] !== line, 'the touch didn’t replace the expired key')
  await page.reload()
  await opened(page)
  assert(touches - start === 1, 'the renewed key signs in with no touch')

  // Expired, as this browser sees it: the Connect screen, and one touch.
  const id = (await device(page)).runners[0].id
  await expireKey(page, id, Date.now() - 1)
  const renewed = sessionLines()[0]
  await page.reload()
  await open(page, 'studio')
  assert(touches - start === 2, `an expired key cost ${touches - start - 1} touches`)
  await until(() => sessionLines().length === 1 && sessionLines()[0] !== renewed, 'the touch didn’t renew the key')
  await signsInAlone(page, false)
  await page.reload()
  await opened(page)
  assert(touches - start === 2, 'the renewed key signs in to a login every tab shares')
  console.log('join: an expired session key cost one touch, which renewed it')
}

/// Enrol and revoke a device: the first browser approves a second, then removes it.
export async function revokeWalk(stub) {
  const { env, lines, sessionLines, rewrite, opened, shot, newPasskey, onScreen, fits, addByCommand, open, firstRunner } = joining(stub)
  const a = await firstRunner(false)
  await sessionWalk(a, { sessionLines, rewrite, opened, open })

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

  // Its session key, revoked from the first browser. It is cut off, though its passkey made the connection it is on,
  // and the login it makes next is refused the key and costs one touch.
  const bKey = () => sessionLines().find(l => l.includes(`--client ${lines()[1].match(/--client (\S+)/)[1]} `))
  await until(bKey, 'the second browser enrolled no session key')
  const revokedLine = bKey()
  await sheet.locator('#devices-close').click()
  await a.locator('.g-sb-foot [data-stop="settings"]').click()
  await a.locator('#settings-devices').click()
  const keyRow = sheet.locator('#session-keys-list li').filter({ hasNotText: '(this browser)' })
  await keyRow.filter({ hasText: / on studio, expires in 6 days/ }).waitFor(wait)
  await fits(a, 'Session Keys')
  await shot(a, 'session-keys', '#session-keys')
  let before = touches
  await keyRow.getByRole('button', { name: /^Revoke / }).click()
  await sheet.locator('#device-result').filter({ hasText: 'needs its passkey to open studio again' }).waitFor(wait)
  assert(bKey() !== revokedLine, 'the revoked key’s line is gone')
  await until(bKey, 'the touch enrolled no new session key')
  assert(bKey() !== revokedLine, 'the revoked key isn’t back')
  assert(touches - before === 1, `a revoked key cost ${touches - before} touches`)
  // The new one works, so it was the revoke that refused the last.
  before = touches
  await signsInAlone(b)
  await b.reload()
  await opened(b)
  assert(touches === before, `the renewed key cost ${touches - before} touches`)
  await signsInAlone(b, false)
  await b.reload()
  await opened(b)
  console.log('join: Settings listed each browser’s session key, and a revoked one was refused: its browser paid one touch, then none')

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
  assert(sessionLines().every(l => l.includes(`--client ${lines()[0].match(/--client (\S+)/)[1]} `)), 'its session keys went with it')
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
  await addByCommand(c, 'studio', 'recovery')
  await open(c, 'studio', 'recovered')
  assert(lines().length === 1, 'the recovering browser has the only line')
  console.log('join: with every enrolled browser gone, farcooler join at the runner’s terminal let a new one back in')
}
