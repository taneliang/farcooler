// One sign-in for every tab (ov-1898): a reload, a second tab, and the tab
// that carried the connection going away each cost no passkey touch, and no
// click, against a real sshd.
//
//   node test/browser/walk-reconnect.mjs daemon --part tabs --fake-daemon BINARY [--dist dist]
//
// Every assertion any tab's virtual authenticator makes is a touch. sshd's own
// log counts the logins. Then Sign Out in one tab must end the login for both.
import { appWalk, authenticator, CONNECTED, enrolled, failures, LIVE, openStudio, origin, runner, session, shoot, SIBLING, touches, watch } from './app-host.mjs'
import { terminalRows } from './frame-steps.mjs'
import { readFileSync } from 'node:fs'

const logins = () => readFileSync(runner.log, 'utf8').split('\n').filter(line => /Accepted publickey/.test(line)).length

/// Wait for the page's Agents, pressing Connect if it asks. Answers whether
/// it asked.
async function arrive(page) {
  await page.waitForFunction(() =>
    document.querySelector('.g-sidebar .g-agent') || (!document.getElementById('status')?.hidden && document.getElementById('status')?.textContent?.includes('Connect to studio')), null, { timeout: 60_000 })
  const asked = !(await page.locator('.g-sidebar .g-agent').count())
  if (asked) await page.click('#status-action')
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
  await costs('the runner closing the connection, as when idle for an hour', async () => {
    for (const socket of [...runner.sockets]) socket.destroy()
    await new Promise(r => setTimeout(r, 1_000))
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

  // Sign Out in one tab ends the login for both.
  await page.evaluate(() => document.querySelector('form[action="/sign-out"]').requestSubmit())
  const until = Date.now() + 10_000
  while (runner.sockets.size && Date.now() < until) await new Promise(r => setTimeout(r, 100))
  if (runner.sockets.size) failures.push('a tab’s connection outlived Sign Out in another')
})
