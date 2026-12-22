// A workday on two real runners, each the disposable workday core
// (crates/daemon/examples/web_workday_runner.rs) behind its own sshd: a new
// browser enrolled from the runner's CLI, a runner switched to, an agent
// started on a checkout, its terminal lost, recovered, watched, taken over and
// dropped, its question answered, its diff read, its landing followed and its
// ticket found by ⌘K (ov-1897), the orchestrator giving way on a tablet (ov-2038)
// (workday-steps.mjs), then shells and agents started, exited and restarted on
// each runner (terminals-walk.mjs).
//
//   node test/browser/walk-ticket.mjs runner --part workday --workday-runner BINARY --workday-cli farcooler

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { appWalk, authenticator, enrolling, failures, makePasskey, me, origin, runner, second, session, shoot, startSecond, touches, workdayCli } from './app-host.mjs'
import { atWork, runCommand } from './frame-steps.mjs'
import { terminalsWalk } from './terminals-walk.mjs'
import { connectIfAsked } from './walk-parts.mjs'
import { answerNeed, assert, chooseCheckout, CONNECTED, findTicket, followLanding, LIVE, nativeTakeover, newTerminal, recoverLost, reviewChanges, secondTab, sheetGivesWay, startAgent, tmuxOutage, typingHere, wait } from './workday-steps.mjs'

await appWalk(async () => {
  const { context, page, passkeys } = session
  async function approve(target) {
    await enrolling(page)
    if (!(await page.locator('#cli-offer').isVisible())) {
      await page.getByText('Approve from the runner CLI', { exact: true }).click()
    }
    const offer = await page.locator('#cli-offer').inputValue()
    const cli = spawnSync(workdayCli, ['enroll-browser', '--account', 'acct-test', '--label', target.name, '--user', me,
      '--host-key', readFileSync(join(target.dir, 'host.pub'), 'utf8').trim()], {
      input: `${offer}\nyes\n`,
      encoding: 'utf8',
      env: { ...process.env, FARCOOLER_HOME: target.runtime },
      timeout: 30_000,
    })
    assert(cli.status === 0, `CLI enrollment failed: ${cli.stderr?.trim().replaceAll("\n", " ") || cli.error}`)
    const code = cli.stderr.match(/compare this code: (\S+)/)?.[1]
    assert(code, 'CLI printed the comparison code')
    await page.locator('#cli-reply').fill(cli.stdout.trim())
    await page.locator('#cli-compare').click()
    await page.locator('#compare:not([hidden])').waitFor(wait)
    assert((await page.textContent('#compare-code')).replace(/\s/g, '') === code, 'CLI comparison code')
    await page.click('#compare-yes')
  }
  async function connectRunner(tab, label) {
    // Straight in when this browser still has the login (ov-1898).
    await connectIfAsked(tab, wait.timeout)
    // Attached, not visible: a runner just added lands on Needs you, whose screen holds the old page unshown (ov-1755).
    await atWork(tab, { ...wait, state: 'attached' })
    await tab.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
    await tab.locator('#runtime-health').filter({ hasText: /^Runner healthy$/ }).waitFor({ ...wait, state: 'attached' })
  }

  await page.goto(origin)
  await makePasskey(page)
  await approve(runner)
  await connectRunner(page, 'studio')
  console.log('new browser accepted a directly transferred enrollment and opened a runner')

  await startSecond()
  await runCommand(page, 'Add a New Runner')
  // The account lists it already, so the way in is from the runners.
  await page.click('#door-have-open')
  await approve(second)
  // The runner just added is the one offered next (ov-1490).
  await connectRunner(page, 'build-box')
  // The runner switcher is the same kind of select as the workspace picker.
  // It is in the runner's sheet (ov-1778).
  async function switchRunner(label) {
    await runCommand(page, 'Runner')
    await page.getByRole('combobox', { name: 'Switch Runner' }).click()
    // Switching loads the page again, and it may go straight to work there.
    await page.evaluate(() => void (window.__before = true))
    await page.getByRole('option', { name: label, exact: true }).click()
    await page.waitForFunction(() => !window.__before, null, wait)
    await connectRunner(page, label)
  }
  await switchRunner('studio')
  await switchRunner('build-box')

  const started = await startAgent(page)
  const before = touches
  await tmuxOutage(page, second.dir)
  assert(touches === before, 'runner health changed without a new passkey sign-in')
  const terminalUrl = await recoverLost(page, started, shoot)
  // The second tab signs in with the same passkey.
  const [held] = await passkeys.held()
  await passkeys.held(held.credentialId)
  await secondTab(context, terminalUrl, async (tab, url) => {
    await authenticator(context, tab)
    await tab.goto(url)
    await connectRunner(tab, 'build-box')
  })
  await nativeTakeover(page, terminalUrl, workdayCli, second.runtime)

  // A dropped SSH session comes back by itself (ov-1653): the page dials and
  // signs in again with no click, so it may say Reconnecting only briefly.
  // Every word the runner line shows is kept, so a passing Reconnecting is
  // seen and a Disconnected (Reconnect asked for) fails the walk.
  await page.evaluate(() => {
    const health = document.getElementById('runner-health')
    globalThis.__healthSeen = []
    new MutationObserver(() => globalThis.__healthSeen.push(health.textContent)).observe(health, { childList: true, characterData: true, subtree: true })
  })
  for (const socket of second.sockets) socket.destroy()
  await page.waitForFunction(() => globalThis.__healthSeen.some(word => /^Reconnecting|^Disconnected$/.test(word)), null, wait)
  await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
  const seen = await page.evaluate(() => globalThis.__healthSeen)
  assert(!seen.includes('Disconnected'), `the page asked for Reconnect after a dropped session: ${seen.join(' → ')}`)
  await page.waitForSelector(LIVE, wait)
  assert(page.url() === terminalUrl, 'reconnect retained the selected terminal')
  await typingHere(page)
  console.log('the selected pane came back by itself after its session dropped')

  await answerNeed(page)
  await reviewChanges(page)
  await followLanding(page, second.dir)
  await findTicket(page, shoot)
  await sheetGivesWay(page, shoot)

  const walk = { cli: workdayCli, shoot, failures }
  await terminalsWalk({ ...walk, page, runtime: second.runtime, label: 'build-box', agents: true, chooseCheckout: () => chooseCheckout(page), work: newTerminal(page), assert, wait })
  // A shell's exit and restart hold on each of the two runners, not only one.
  await switchRunner('studio')
  await terminalsWalk({ ...walk, page, runtime: runner.runtime, label: 'studio', agents: false, chooseCheckout: () => chooseCheckout(page), work: newTerminal(page), assert, wait })
})
