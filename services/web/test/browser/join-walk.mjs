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
//   account, its code typed at /connect anyway, Add a New Runner for it again
//   (the terminal says what the page warns of, before its question, ov-2040),
//   and the command run on another computer than the one chosen;
// - a second runner added from a terminal of the first's lands on its own Board (ov-2035), and so does a page
//   reopened on it, and one that names a terminal it no longer has, which says so;
// - a second browser, on its own profile and passkey, is approved by the
//   first (its code pasted there), with both screens showing one code;
// - one passkey touch enrolls each browser's session key (ov-1899): a reload
//   and a new connection after it cost no touch, an expired or revoked key
//   costs one, and so does an idle one (ov-2144), and Settings lists each key and revokes one;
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
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { device, expireKey, freshBrowser, makePasskey, me, origin, runner, session, shoot, statusSays, touches, workdayCli, second as another, startSecond } from './app-host.mjs'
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
  /// (ov-1597): it opens on Make Passkey, with a passkey from another device
  /// as the second choice (ov-2037), which proves the statement reached the
  /// relay. This browser's authenticator doesn't hold that passkey.
  const newPasskey = async (page, toDevice) => {
    await statusSays(page, 'can’t tell whether this browser already has your passkey', 30_000).catch(() => {
      throw new Error('a new browser didn’t offer a passkey from another device, so the first browser’s pin statement never reached the relay')
    })
    assert((await page.textContent('#status-cancel')) === 'Use a Passkey From Another Device', 'the second choice is a passkey from another device')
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
  function joinAt(joinCode, label, at = runner) {
    const run = spawn(workdayCli, ['join', joinCode, '--relay', stub.relay, '--host-key', join(at.dir, 'host.pub'), '--label', label, '--user', me], { env: { ...env, FARCOOLER_HOME: at.runtime }, stdio: ['pipe', 'pipe', 'pipe'] })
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

  /// What the terminal says before its question (ov-2147): the account by its ID and the relay's host, as the stub isn't
  /// Far Cooler's own relay, then a runner the account lists already, as that relay's word (ov-2040), or no such line.
  const agrees = (said, label, listed) => {
    const asked = said.split('Type yes to continue')[0].split('\n')
    const says = (start, want) => {
      const line = asked.find(l => l.startsWith(start)) ?? ''
      assert(line === want, `before its question the terminal says “${line}”, not “${want}”: ${said.slice(0, 600)}`)
    }
    says('The account:', 'The account: ID acct-test')
    says('The relay:', `The relay: ${new URL(stub.relay).host}, which isn't Far Cooler's own. Go on only if you or your team runs it.`)
    says('Already ', listed ? `Already listed there, that relay says: ${label}` : '')
    assert(!said.includes('Type yes to replace it'), `a pairing with the same account isn't one to replace: ${said.slice(0, 900)}`)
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
    const listed = stub.runners.some(r => r.name === label)
    try {
      await page.waitForSelector('#compare:not([hidden])', wait).catch(e => {
        throw new Error(`no code on screen; farcooler join ${run.exitCode === null ? 'is still running' : `ended ${run.exitCode}`}: ${heard.said.replaceAll('\n', ' ').slice(-600)}; page note: ${e.message.split('\n')[0]}`)
      })
      agrees(heard.said, label, listed)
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
      const prompts = touches
      await page.click('#compare-yes')
      const [status] = await exited
      assert(status === 0 && done.test(heard.said), `farcooler join ended ${status}: ${heard.said.replaceAll('\n', ' ').slice(-400)}`)
      assert(stub.audit.slice(before).join() === 'runner.join_approved,runner.registered', `the relay saw ${stub.audit.slice(before)}`)
      // They Match's touch enrolled this browser's session key too, so the page goes straight in (ov-2036).
      await opened(page)
      assert(touches - prompts === 1, `They Match and what followed cost ${touches - prompts} touches, not 1`)
    } finally {
      stop()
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
    assert(lines().length === 1, `the runner has ${lines().length} device lines`)
    await opened(a, capture && 'runner-added')
    assert(await a.evaluate(() => window.__sameDocument === true), 'the runner appeared without a reload')
    assert((await spaceOptions(a)).length, 'the workspaces are in the palette')
    console.log('join: a new browser’s first screen listed the account’s runners, and Add a New Runner added one and its workspaces with no reload')
    return a
  }

  return { env, lines, sessionLines, rewrite, opened, shot, newPasskey, onScreen, fits, joinAt, agrees, commandOn, addByCommand, open, firstRunner }
}

/// Join a runner: the first browser adds one, and is told of the one it can't open.
export async function joinWalk(stub) {
  const { env, lines, opened, shot, fits, joinAt, agrees, commandOn, addByCommand, open, firstRunner } = joining(stub)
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
  await a.locator('#door-guard:not([hidden])').filter({ hasText: /Already in your account:.*studio.*Don’t add them again/ }).waitFor(wait)
  await shot(a, 'add-new-listed')
  await addByCommand(a, 'studio', null, /studio was already in your account, so nothing was added twice\./)
  assert(stub.runners.filter(r => r.name === 'studio').length === 1, 'studio is listed once')
  await open(a, 'studio')
  console.log('join: Add a New Runner for a listed runner said so before its question, let the browser in and added nothing twice')

  // Another runner, added from a page on a terminal of studio's: nothing of studio's goes with it (ov-2035).
  stub.knows(await startSecond())
  const onBoard = (name, said) => a.waitForFunction(([name, said]) => document.querySelector('#g-page .g-board')?.getClientRects().length
    && document.querySelector('.runner-name')?.textContent === name && (document.querySelector('.g-board-said')?.textContent ?? '') === said
    && document.querySelector('.g-switch-name')?.textContent.includes('workday') && !new URLSearchParams(location.search).has('terminal'), [name, said], wait)
    .catch(async () => { throw new Error(`not on ${name}’s Board${said && `, saying “${said}”`}: ${a.url()} ${(await a.innerText('#g-page')).slice(0, 200)}`) })
  const newShell = async () => {
    await runCommand(a, 'New Terminal')
    await a.locator('#work-preset').selectOption('shell')
    await a.click('#work-start')
    await a.waitForFunction(() => new URLSearchParams(location.search).has('terminal') && document.getElementById('g-terminal-name')?.getClientRects().length, null, wait)
    return a.evaluate(() => new URL(history.state.exact).searchParams.get('terminal'))
  }
  await newShell()
  await runCommand(a, 'Add a New Runner')
  const added = joinAt(await commandOn(a), 'build-box', another)
  try {
    await a.waitForSelector('#compare:not([hidden])', wait)
    // The page's warning named build-box too, which this browser has never opened.
    assert((await a.textContent('#door-have')).includes('build-box'), 'the page warns of build-box')
    agrees(added.heard.said, 'build-box', true)
    await a.click('#compare-yes')
    const [status] = await added.exited
    assert(status === 0, `farcooler join on build-box ended ${status}: ${added.heard.said.slice(-400)}`)
  } finally {
    added.stop()
  }
  await opened(a)
  await onBoard('build-box', '')
  await shot(a, 'second-runner-board')
  await a.reload()
  await onBoard('build-box', '')
  const id = await newShell()
  const link = a.url()
  await a.goto('about:blank')
  for (const verb of ['stop', 'remove']) execFileSync(workdayCli, ['terminal', verb, id], { env: { ...env, FARCOOLER_HOME: another.runtime } })
  await a.goto(link)
  await onBoard('build-box', 'That terminal is gone.')
  // The words go under the head, which stays at the top of the page, level with the pane's or its rail.
  for (const width of [390, 768, 1024, 1280]) {
    await a.setViewportSize({ width, height: 800 })
    await a.waitForFunction(() => {
      const top = q => document.querySelector(q).getBoundingClientRect().top
      return top('.g-board-head') === top('#g-page .page') && top('.g-board-said') > top('.g-board-head') && document.documentElement.scrollWidth <= innerWidth
    }, null, wait).catch(() => { throw new Error(`the Board's head is not at the top of its page at ${width} px`) })
  }
  await shot(a, 'terminal-gone')
  console.log('join: a second runner landed on its own Board, and so did a link to a terminal it no longer has, which said so')
}

/// Wait for `met` to answer something true.
async function until(met, otherwise) {
  const deadline = Date.now() + 15_000
  while (!met()) {
    if (Date.now() > deadline) throw new Error(otherwise)
    await new Promise(r => setTimeout(r, 100))
  }
}

/// Wait for `page`'s browser to keep the session key on `line`. It does so only once the runner answers, after the
/// runner's file has the line, and a reload in between loses the key and costs a touch.
async function keepsKey(page, line) {
  const blob = line.trim().split(' ecdsa-sha2-nistp256 ')[1].split(' ')[0]
  const deadline = Date.now() + 15_000
  const kept = () => page.evaluate(async blob => {
    const db = await new Promise(r => (indexedDB.open('farcooler').onsuccess = e => r(e.target.result)))
    const all = await new Promise(r => (db.transaction('device').objectStore('device').getAll().onsuccess = e => r(e.target.result)))
    db.close()
    return all.some(d => d.key && d.line?.includes(blob))
  }, blob)
  while (!(await kept())) {
    if (Date.now() > deadline) throw new Error('the browser never kept the session key its runner enrolled')
    await new Promise(r => setTimeout(r, 100))
  }
}

/// One touch, then none, until the key ends (ov-1899). `page` just went in to
/// studio, on the key They Match enrolled (ov-2036).
async function sessionWalk(page, { sessionLines, rewrite, opened, open }) {
  await until(() => sessionLines().length === 1, 'They Match enrolled no session key')
  const [line] = sessionLines()
  await keepsKey(page, line)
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
  await keepsKey(page, sessionLines()[0])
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
  await keepsKey(page, sessionLines()[0])
  console.log('join: an expired session key cost one touch, which renewed it')

  // Idle for over 3 days (ov-2144): its line, never used, ends in 3 days, so it was enrolled four days ago. sshd takes
  // the key and the daemon ends that login, so the page connects again by itself for the passkey. First on a login of
  // the tab's own, then on one every tab shares.
  for (const shared of [false, true]) {
    await signsInAlone(page, !shared)
    const before = touches
    const [idle] = sessionLines()
    const threeDays = new Date(Date.now() + 3 * 86_400_000).toISOString().replace(/[-:T]|\.\d+Z/g, '')
    rewrite(l => l === idle ? l.replace(/expiry-time="\d{14}Z"/, `expiry-time="${threeDays}Z"`) : l)
    assert(sessionLines()[0].includes(threeDays), 'the session key’s line wasn’t aged')
    for (const socket of runner.sockets) socket.destroy()
    await page.reload()
    const cant = statusSays(page, 'Can’t connect', wait.timeout).then(async () => {
      throw new Error(`an idle key got an error screen: ${await page.textContent('#status')}`)
    })
    cant.catch(() => {})
    await Promise.race([opened(page), cant])
    assert(touches - before === 1, `an idle key${shared ? ', on a shared login,' : ''} cost ${touches - before} touches`)
    await until(() => sessionLines().length === 1 && !sessionLines()[0].includes(threeDays), 'the touch didn’t renew the idle key')
    await keepsKey(page, sessionLines()[0])
  }
  console.log('join: a session key unused for 3 days cost one touch and no error screen, which renewed it')

  // The renewed key signs in to a login every tab shares.
  const signedIn = touches
  logins = log()
  for (const socket of runner.sockets) socket.destroy()
  await page.reload()
  await opened(page)
  assert(touches === signedIn && log() > logins && byKey(), `the renewed key cost ${touches - signedIn} touches`)
}

/// Enrol and revoke a device: the first browser approves a second, then removes it.
export async function revokeWalk(stub) {
  const { env, lines, sessionLines, rewrite, opened, shot, newPasskey, onScreen, fits, addByCommand, open, firstRunner } = joining(stub)
  const a = await firstRunner(false)
  await sessionWalk(a, { sessionLines, rewrite, opened, open })

  // A new key's notification opens Devices (ov-2130), on its runner or on whichever opens.
  const { id: runnerId } = (await device(a)).runners[0]
  for (const at of [`/?runner=${runnerId}&view=devices`, '/?view=devices']) {
    await a.goto(origin + at)
    await a.locator('#devices #devices-list li').first().waitFor(wait)
    await a.locator('#devices-close').click()
    await opened(a)
    assert(!new URL(a.url()).search.includes('devices'), `a reload would open Devices again: ${a.url()}`)
  }
  console.log('devices: a new key’s notification opens the sheet')

  // 1. A second browser, approved by the first with no app.
  const second = await freshBrowser()
  const b = second.page
  await b.goto(origin)
  await newPasskey(b, true)
  const offer = await b.locator('#cli-offer').inputValue()
  await fits(b, 'Approve From Another Device')
  await shot(b, 'approve-new-device')
  const bPasskey = (await b.textContent('#offer-fingerprint')).split(': ')[1]

  // By Enter, not runCommand's click: only the keyboard makes focus on a heading visible.
  await a.keyboard.press('ControlOrMeta+k')
  // Typed once the box has the focus: with its first letters lost to the page behind, Enter opens Devices, at its top.
  await a.locator('.ui-palette-input:focus').waitFor(wait)
  await a.keyboard.type('Add a Device')
  await a.getByRole('option', { name: /^Add a Device/ }).first().waitFor(wait)
  await a.keyboard.press('Enter')
  const sheet = a.locator('#devices')
  await sheet.waitFor(wait)
  assert((await a.evaluate(() => document.activeElement?.id)) === 'device-add', 'Add a Device opens the sheet at that heading')
  await onScreen(a, '#device-add')
  const focused = await a.evaluate(() => {
    const heading = document.activeElement
    return { keyboard: heading.matches(':focus-visible'), outline: getComputedStyle(heading).outlineStyle }
  })
  assert(focused.keyboard && focused.outline === 'none', `the heading Add a Device moves focus to is no control, so it draws no ring: ${JSON.stringify(focused)}`)
  await shot(a, 'add-a-device')
  await sheet.locator('#devices-close').click()
  await runCommand(a, 'Devices')
  await sheet.locator('#devices-list li').first().waitFor(wait)
  // This browser opened the runner a moment ago, and the runner noted it (ov-1957).
  await sheet.locator('#devices-list li').first().filter({ hasText: /Last used (just now|\d+ minutes ago)/ }).waitFor(wait)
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
  // The approving sheet says so by itself, in the code's place, and lists it.
  await sheet.locator('#device-result').filter({ hasText: /^.+ was added, and it opens studio now\.$/ }).waitFor(wait)
  assert(await sheet.locator('#device-compare').isHidden(), 'the code stays up once the device is in')
  assert((await sheet.locator('#devices-list li').count()) === 2, 'the sheet lists the device it added')
  await shot(a, 'device-added', '#device-result')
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
  // The row says when the key was made and last used (ov-1944): the second browser opened with its passkey, so its
  // key has signed in to nothing yet.
  await keyRow.filter({ hasText: /\(added today\) on studio\. Created just now, last used never, expires in 6 days/ }).waitFor(wait)
  await fits(a, 'Session Keys')
  await shot(a, 'session-keys', '#session-keys')
  let before = touches
  await keyRow.getByRole('button', { name: /^Revoke / }).click()
  await sheet.locator('#device-result').filter({ hasText: 'needs its passkey to open studio again' }).waitFor(wait)
  assert(bKey() !== revokedLine, 'the revoked key’s line is gone')
  await until(bKey, 'the touch enrolled no new session key')
  assert(bKey() !== revokedLine, 'the revoked key isn’t back')
  await keepsKey(b, bKey())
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
  // The link's toast, found by what it is about.
  const reconnect = b.locator('.ui-toast[data-notice="link"] .ui-button', { hasText: 'Reconnect' })
  await reconnect.waitFor(wait)
  await reconnect.click()
  await b.locator('.ui-toast[data-notice="link"] .ui-toast-title, #status-detail').filter({ hasText: /rejected|didn’t accept|removed|passkey|key/i }).first().waitFor(wait)
  assert(!(await b.textContent('#runner-health')).startsWith('Connected'), 'the removed browser can’t sign in again')
  await shot(b, 'removed-browser')

  // The runner's audit log holds each approval and removal.
  const events = () => execFileSync('sqlite3', [join(runner.runtime, 'farcooler.db'), "SELECT kind || ' ' || detail FROM people_events WHERE kind LIKE 'device_%' ORDER BY id"], { encoding: 'utf8' }).trim().split('\n')
  const logged = events()
  assert(logged.map(l => l.split(' ')[0]).join() === 'device_added,device_added,device_removed', `the audit log holds ${logged}`)
  console.log('join: the runner’s audit log holds both approvals and the removal')

  // Sign Out ends this browser's session key on the runner, over the connection the page has (ov-2144). Its passkey's
  // line stays.
  const signOut = async page => {
    const before = touches
    await page.evaluate(() => document.querySelector('form[action="/sign-out"]').requestSubmit())
    await page.waitForFunction(() => document.body?.innerText === 'signed out', null, { timeout: 30_000 }).catch(async () => {
      throw new Error(`Sign Out didn’t finish: ${await page.textContent('#sign-out-title')} ${await page.textContent('#sign-out-detail')}`)
    })
    assert(sessionLines().length === 0, `Sign Out left a session key on the runner: ${sessionLines()}`)
    assert(touches === before, `Sign Out cost ${touches - before} touches`)
  }
  assert(sessionLines().length === 1, 'the first browser has a session key to end')
  await signOut(a)
  assert(lines().length === 1, 'Sign Out took the passkey’s line too')
  console.log('join: Sign Out ended the session key over the page’s connection')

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

  // And Sign Out on a page with no connection makes one with the key itself, for no touch (ov-2144).
  await until(() => sessionLines().length === 1, 'the recovering browser enrolled no session key')
  await keepsKey(c, sessionLines()[0])
  await c.goto(`${origin}/?runner=none`)
  await statusSays(c, 'This runner is unavailable')
  await signOut(c)
  console.log('join: Sign Out with no connection open ended the session key too')
}
