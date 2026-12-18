// One sign-in for every tab (ov-1898): a reload, a second tab, and the tab
// that carried the connection going away each cost no passkey touch, and no
// click, against a real sshd.
//
//   node test/browser/walk-reconnect.mjs daemon --part tabs --fake-daemon BINARY [--dist dist]
//
// --door BINARY (crates/rtc's `door` example) puts the runner's real end of the
// data channel in the stand-in's place, to check both ends speak one wire.
//
// Every assertion any tab's virtual authenticator makes is a touch. sshd's own
// log counts the logins. Five tabs with a split each, and two on a runner that
// allows two channels, must all work: a tab the login has no room for signs in
// for itself. Then Sign Out in one tab must end the login for both.
import { appWalk, authenticator, CONNECTED, edit, enrolled, failures, LIVE, me, openStudio, origin, runner, second as behind, session, shoot, SIBLING, startSecond, studio, touches, watch } from './app-host.mjs'
import { openTerminal, pickSpace, runCommand, showNeeds, terminalRows, waitForOptions } from './frame-steps.mjs'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connectIfAsked } from './walk-parts.mjs'

const logins = () => [runner, behind].flatMap(r => (r ? readFileSync(r.log, 'utf8').split('\n') : [])).filter(line => /Accepted publickey/.test(line)).length

/// Wait for the page's Agents, pressing Connect if it asks. Answers whether
/// it asked.
async function arrive(page) {
  const asked = await connectIfAsked(page)
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 60_000 })
  return asked
}

/// Type into the first terminal, and see the runner take it.
async function types(page, text) {
  if (!(await page.locator(LIVE).count())) await terminalRows(page).first().click()
  await page.waitForSelector(LIVE, { timeout: 30_000 })
  await page.locator(`${LIVE} .xterm-helper-textarea`).focus()
  await page.keyboard.type(text)
  for (let i = 0; i < 100 && !runner.typed().includes(text); i++) await new Promise(r => setTimeout(r, 100))
  if (!runner.typed().includes(text)) failures.push(`${JSON.stringify(text)} typed in a tab never reached the runner`)
}

/// The runner ends every connection, and a tab signs in again by itself. The
/// page looks every 3 s whether its connection closed, so what is typed sooner
/// goes nowhere.
async function dropped() {
  const before = logins()
  for (const socket of [...runner.sockets]) socket.destroy()
  for (let i = 0; i < 100 && logins() === before; i++) await new Promise(r => setTimeout(r, 100))
  await new Promise(r => setTimeout(r, 1_000))
}

/// Do `act`, and count what it costs.
async function costs(what, act, { free = true } = {}) {
  const before = { touches, logins: logins() }
  const asked = await act()
  await new Promise(r => setTimeout(r, 300))
  const cost = { touches: touches - before.touches, logins: logins() - before.logins }
  console.log(`${what}: ${cost.touches} touches, ${cost.logins} SSH logins, ${asked ? 'asked for a click' : 'no click'}`)
  if (free && (cost.touches || asked)) failures.push(`${what} cost ${cost.touches} touches${asked ? ' and a click' : ''}`)
}

await appWalk(async () => {
  const { context } = session
  const page = await enrolled()
  await openStudio(page)
  await types(page, 'first;')

  await costs('a reload', async () => {
    await page.reload()
    return await arrive(page)
  })
  await types(page, 'reloaded;')

  let second
  const open = async () => {
    second = await context.newPage()
    watch(second)
    await authenticator(context, second)
    await second.goto(origin)
    return await arrive(second)
  }
  await costs('a second tab', open)
  await types(second, 'second;')
  await types(page, 'both;')

  await costs('reloading the tab that carries the connection', async () => {
    await page.reload()
    return await arrive(page)
  })
  await types(second, 'carried;')

  await costs('closing the other tab', async () => {
    await second.close()
    await types(page, 'left;')
    return false
  })
  await page.waitForFunction(re => [...document.querySelectorAll('body *')].some(e => !e.children.length && new RegExp(re).test(e.textContent.trim())), CONNECTED.source, { timeout: 15_000 }).catch(() => failures.push('the page never said it is connected directly'))
  await shoot(page, 'shared-after-reloads')

  // Reopening goes back to where this browser was (ov-1930): a reload, and a
  // cold reopen at the bare address, land on the runner and on the page and
  // ticket that were open, with no chooser and no touch.
  const here = u => new URL(u).pathname + new URL(u).search + new URL(u).hash
  const reopens = async (what, go) => {
    const want = here(page.url())
    if (!new URL(page.url()).searchParams.get('runner')) failures.push(`${what}: the page names no runner before it is reopened`)
    await costs(what, async () => {
      await go()
      return await arrive(page)
    })
    if (here(page.url()) !== want) failures.push(`${what} landed on ${here(page.url())}, not ${want}`)
  }
  await reopens('a reload at the last place', () => page.reload())
  // Moving inside the app after connecting (the shell's own navigator, not a
  // goto) moves where the next cold reopen lands.
  const atFirst = here(page.url())
  await showNeeds(page)
  for (let i = 0; i < 100 && here(page.url()) === atFirst; i++) await new Promise(r => setTimeout(r, 100))
  if (here(page.url()) === atFirst) failures.push('opening Needs you inside the app left the address as it was')
  await reopens('a cold reopen at the bare address after moving inside the app', () => page.goto(origin))
  await reopens('a cold reopen at the bare address', () => page.goto(origin))

  // A browser started afresh holds no shared login (its worker is new): a tab
  // restored at its address, and one opened at the bare address, both go in
  // at once on the runner and page that were open, asking the passkey once and
  // never showing Connect. A quiet reopen the browser refuses (Safari
  // wants a click) falls back to the plain Connect screen with the chooser,
  // and never asks again by itself. A cold tab costs 1 touch here because the
  // fake daemon takes no session keys (ov-1899); with a real runner's session
  // key it costs none.
  const coldTab = async (what, { restored, refuse = false }) => {
    const want = here(page.url())
    const tab = await context.newPage()
    watch(tab)
    await authenticator(context, tab)
    await tab.addInitScript(refuse => {
      delete globalThis.SharedWorker
      if (refuse) globalThis.__fcRefuseOnce = true
    }, refuse)
    const before = { touches, logins: logins() }
    await tab.goto(restored ? `${origin}${want}` : origin)
    if (refuse) {
      await tab.waitForFunction(() => document.getElementById('status')?.textContent?.includes('Connect to'), null, { timeout: 30_000 }).catch(() => failures.push(`${what}: a refused quiet reopen never fell back to the plain Connect screen`))
      await tab.waitForSelector('#runner-choice:not([hidden])', { timeout: 10_000 }).catch(() => failures.push(`${what}: a refusal never offered the chooser`))
      await new Promise(r => setTimeout(r, 2_000))
      if (touches !== before.touches) failures.push(`${what}: a refusal was followed by ${touches - before.touches} more touches`)
      if (!await tab.locator('#status-action', { hasText: /^Connect$/ }).count()) failures.push(`${what}: the Connect screen has no Connect button`)
      if (await tab.locator('#status-action', { hasText: /^Use Passkey$/ }).count()) failures.push(`${what}: a refusal offered a second ask`)
    } else {
      const asked = await arrive(tab)
      const spent = touches - before.touches
      console.log(`${what}: ${spent} touches, ${asked ? 'asked for a click' : 'no click'}`)
      if (asked || spent > 1) failures.push(`${what} cost ${spent} touches${asked ? ' and a click' : ''}`)
      if (here(tab.url()) !== want) failures.push(`${what} landed on ${here(tab.url())}, not ${want}`)
    }
    await tab.close()
  }
  await coldTab('a restored tab, with no shared login', { restored: true })
  await coldTab('a cold start at the bare address, with no shared login', { restored: false })
  await coldTab('a restored tab whose passkey is refused', { restored: true, refuse: true })
  await coldTab('a cold start whose passkey is refused', { restored: false, refuse: true })

  // Every way back, for the report. What isn't asserted says what it costs.
  await costs('the network going and coming back', async () => {
    await context.setOffline(true)
    await page.evaluate(() => dispatchEvent(new Event('offline')))
    await new Promise(r => setTimeout(r, 2_000))
    await context.setOffline(false)
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await types(page, 'online;')
    return false
  })
  await costs('leaving the site and coming back', async () => {
    await page.goto(`https://${SIBLING}/`)
    await new Promise(r => setTimeout(r, 3_000))
    await page.goto(origin)
    return await arrive(page)
  })
  await costs('the runner ending the connection, as after 24 hours', async () => {
    await dropped()
    await types(page, 'again;')
    return false
  }, { free: false })

  await costs('a second tab after that', open)
  // Two tabs lose the connection at once: one signs in for both.
  await costs('two tabs losing the connection at once', async () => {
    for (const socket of [...runner.sockets]) socket.destroy()
    await new Promise(r => setTimeout(r, 3_000))
    await types(page, 'one;')
    await types(second, 'two;')
    return false
  }, { free: false })
  if (runner.sockets.size !== 1) failures.push(`two tabs hold ${runner.sockets.size} connections to sshd, not one`)

  await second.close()

  // No room left on a login (sshd's MaxSessions): the tab that finds none signs
  // in for itself, and every terminal on screen works in every tab. Three tabs
  // of a session and a split's two terminals fit in ten channels.
  const splitWorks = async (tab, what) => {
    for (const stage of ['#terminal', '#side-stage']) {
      await tab.waitForSelector(`${stage} [data-attached="true"]:not([hidden])`, { timeout: 20_000 }).catch(() => failures.push(`${what}: ${stage} never showed its terminal`))
    }
    const notes = await tab.evaluate(() => ['pane-note', 'side-note'].map(id => document.getElementById(id)).filter(e => e && !e.hidden).map(e => e.textContent))
    if (notes.length) failures.push(`${what} said ${JSON.stringify(notes)}`)
  }
  // The fake daemon's Billing workspace has a shell and an agent.
  writeFileSync(join(runner.dir, 'billing'), '')
  await page.reload()
  await arrive(page)
  await waitForOptions(page, options => options.includes('Billing · Studio'))
  await pickSpace(page, 'Billing · Studio')
  await openTerminal(page, 'billing shell')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  await runCommand(page, 'Commands')
  await page.locator('#workspace-commands').getByRole('button', { name: /^Split Pane/ }).click()
  await page.waitForFunction(() => document.getElementById('workspace-side')?.dataset.focused === 'true')
  await openTerminal(page, 'billing agent')
  await page.locator('#workspace-side').getByRole('button', { name: 'Raw Terminal' }).click()
  await splitWorks(page, 'the first tab')
  const at = page.url()
  const tabs = [page]
  const before = { touches, logins: logins() }
  for (let n = 2; n <= 5; n++) {
    await costs(`tab ${n} with a split`, async () => {
      const tab = await context.newPage()
      tabs.push(tab)
      watch(tab)
      await authenticator(context, tab)
      await tab.goto(at)
      const asked = await arrive(tab)
      await splitWorks(tab, `tab ${n}`)
      return asked
    }, { free: n !== 4 })
  }
  if (touches - before.touches !== 1 || logins() - before.logins !== 1) failures.push(`five tabs with a split cost ${touches - before.touches} touches and ${logins() - before.logins} logins after the first, not 1`)
  for (const [i, tab] of tabs.entries()) await splitWorks(tab, `tab ${i + 1} with five open`)
  await shoot(tabs.at(-1), 'fifth-tab-split')
  for (const tab of tabs.slice(1)) await tab.close()
  await page.click('#close-split')

  await runner.limit(2)
  await dropped()
  await types(page, 'low;')
  for (const n of [2, 3]) {
    await costs(`tab ${n} on a runner that allows 2 channels`, open, { free: false })
    await types(second, `low${n};`)
    await types(page, `still${n};`)
    await costs('reloading it', async () => {
      await page.reload()
      return await arrive(page)
    })
    await types(page, `kept${n};`)
    await second.close()
  }
  await runner.limit(10)
  await dropped()
  await types(page, 'ten;')

  // A runner behind the one in front: signed in to once, with its own Connect,
  // and then shared like the first.
  await startSecond()
  behind.enroll(runner.keyA())
  await edit(page, { runners: [studio(), { id: 'r2', label: 'build-box', user: me, host_key: behind.hostKey, token: '', why: '' }] })
  await page.reload()
  await arrive(page)
  const note = page.locator('.g-needs-runner').filter({ hasText: 'build-box' })
  const listed = page.locator('.g-needs .g-need', { hasText: 'Run the tests on build-box?' })
  await costs('signing in to a second runner', async () => {
    await showNeeds(page)
    await note.getByRole('button', { name: 'Connect', exact: true }).click()
    await listed.waitFor({ timeout: 30_000 })
    return true
  }, { free: false })
  await costs('a reload with two runners', async () => {
    await page.reload()
    const asked = await arrive(page)
    await showNeeds(page)
    await listed.waitFor({ timeout: 30_000 })
    return asked
  })
  // Choosing another runner changes where the next reopen lands. The address
  // names a runner readably, so the runner kept is read from what the page kept.
  const kept = () => page.evaluate(() => {
    try {
      return new URL(JSON.parse(localStorage.getItem('fc-last-place')).href, location.origin).searchParams.get('runner')
    } catch {
      return null
    }
  })
  const keeps = async (id, what) => {
    for (let i = 0; i < 300 && (await kept()) !== id; i++) await new Promise(r => setTimeout(r, 100))
    if ((await kept()) !== id) failures.push(`${what}: the page kept ${await kept()}, not ${id}`)
  }
  const first = await kept()
  await costs('choosing the second runner', async () => {
    await page.goto(`${origin}/?runner=r2`)
    return await arrive(page).catch(() => true)
  }, { free: false })
  await keeps('r2', 'choosing the second runner')
  await costs('a reopen after choosing the second runner', async () => {
    await page.goto(origin)
    return await arrive(page)
  })
  await keeps('r2', 'a reopen after choosing the second runner')
  await costs('choosing the first runner again', async () => {
    await page.goto(`${origin}/?runner=${first}`)
    return await arrive(page).catch(() => true)
  }, { free: false })
  await keeps(first, 'choosing the first runner again')
  await costs('a reopen after choosing the first runner again', async () => {
    await page.goto(origin)
    return await arrive(page)
  })
  await keeps(first, 'a reopen after choosing the first runner again')
  await open()

  // Sign Out in one tab ends the login for both, and forgets the last place.
  await page.evaluate(() => document.querySelector('form[action="/sign-out"]').requestSubmit())
  const until = Date.now() + 10_000
  while (runner.sockets.size + behind.sockets.size && Date.now() < until) await new Promise(r => setTimeout(r, 100))
  if (runner.sockets.size + behind.sockets.size) failures.push('a tab’s connection outlived Sign Out in another')
  await new Promise(r => setTimeout(r, 1_000))
  if (await page.evaluate(() => localStorage.getItem('fc-last-place')) !== null) failures.push('Sign Out left the last place remembered')
  await page.goto(origin)
  await new Promise(r => setTimeout(r, 2_000))
  if (new URL(page.url()).searchParams.get('runner')) failures.push('a reopen after Sign Out went to a runner, not the chooser')
})
