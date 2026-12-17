// Needs you across two runners and three workspaces, over real sshds in front
// of fake daemons:
//
// - both runners' asks are listed, each naming its runner, at one touch each;
//   an answer reaches only the runner its row is on; with one runner offline
//   the other's ask stays (ov-861);
// - the picker scopes the terminals and the plan to one workspace at a time and
//   remembers the pick, while Needs you lists every workspace's items; the plan
//   column shows its initiative, builder and ticket (ov-871, ov-875, ov-1445);
// - Needs you has the keyboard as it shows; Enter opens an item's ticket, a plan
//   card opens its ticket, where a note is added, and a decision is answered
//   on Needs you (ov-1755);
// - rows open what they name: an asking agent its ask, a review its changes,
//   and a phone's Landings lights its own tab (ov-1894);
// - stopped work says so and comes back (ov-1896): failed and exited agents are
//   listed with their state and restart, and an ended or missing orchestrator
//   is restarted or started in the pane.
//
//   node test/browser/walk-needs-you.mjs daemon --fake-daemon BINARY

import { spawnSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { LIVE, appWalk, built, edit, enrolled, failures, me, openStudio, origin, runner, second, shoot, startSecond, statusSays, studio, touches, waitForFile } from './app-host.mjs'
import { agentTitles, atWork, needsCount, openTerminal, pickSpace, pickedSpace, runCommand, showBoard, showNeeds, showPlan, spaceOptions, waitForOptions } from './frame-steps.mjs'

/// The fake runner's Billing and its two terminals, the newest last (crates/web/examples/fake_daemon.rs).
const BILLING = '01990000-0000-7000-8000-0000000000a2'
const BILLING_TERMINALS = ['01990000-0000-7000-8000-00000000000d', '01990000-0000-7000-8000-00000000000e']

/// Show a tab of the ticket's page.
const tab = (page, name) => page.locator('.g-ticket-tabs').getByRole('tab', { name }).click({ timeout: 10_000 }).catch(() => failures.push(`no ${name} tab at ${page.url()}`))

/// Needs You across every runner this browser is enrolled on (ov-861): two
/// real sshds, each in front of a fake daemon with one ask waiting.
/// On reload only the foreground runner needs a touch. The other offers
/// Connect with an explanation. One more touch shows both asks;
/// an answer reaches only the runner the row is on; and with the second runner
/// offline, the first one's ask is still listed after reload.
async function everyRunner(page) {
  await startSecond()
  second.enroll(runner.keyA())
  // build-box also has a blocked agent, which offers only Open.
  writeFileSync(join(second.dir, 'blocked'), '')
  await edit(page, { runners: [studio()] })
  // The previous walk may have used a different granted runner ID.
  await page.goto(origin)
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForFunction(() => Boolean(history.state?.workspaceScope), null, { timeout: 120_000 })
  await edit(page, {
    runners: [
      studio(),
      { id: 'r2', label: 'build-box', user: me, host_key: second.hostKey, token: '', why: '' },
    ],
  })
  const deferred = page.locator('.g-needs-runner').filter({ hasText: 'build-box' })
  const connectOther = deferred.getByRole('button', { name: 'Connect', exact: true })
  // Chromium reloads with no history state when the page writes its address
  // as the reload starts, as it does once the runner's name is read: build-box
  // then signed in with no Connect (ov-1888). Here the state is always gone.
  await page.evaluate(() => history.replaceState(null, '', location.href))
  const lost = touches
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await atWork(page, { timeout: 120_000 })
  await showNeeds(page)
  await connectOther.waitFor({ timeout: 60_000 })
  if (touches - lost !== 1) failures.push(`a reload that lost its history state cost ${touches - lost} touches, not 1`)
  const before = touches
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  // The reload was on Needs you, which holds the old work page hidden behind it.
  await atWork(page, { state: 'attached', timeout: 120_000 })
  await showNeeds(page)
  // Glacier's Needs you (ov-1755): a row's data-need is the item's id, after
  // its runner's id and a bar when the runner is behind the one in front, and
  // a runner Needs you can't list is a .g-needs-runner note.
  const named = { '': 'studio', r2: 'build-box' }
  const rows = () => page.$$eval('.g-needs .g-need', rows => rows.map(r => ({
    text: r.querySelector('.g-title')?.textContent ?? '', from: r.dataset.need.includes('|') ? r.dataset.need.split('|')[0] : '',
  }))).then(list => list.map(({ text, from }) => ({ text, runner: named[from] ?? from })))
  const secondCard = page.locator('.g-needs .g-need').nth(1)
  await connectOther.waitFor({ timeout: 60_000 })
  const deferredText = await deferred.evaluate(note => note.firstElementChild?.textContent)
  if (deferredText !== 'build-box is not connected yet. Select Connect, then touch your passkey when your browser asks.') {
    failures.push(`the deferred runner notice says ${JSON.stringify(deferredText)}`)
  }
  if (touches - before !== 1) failures.push(`returning with two runners cost ${touches - before} touches before Connect, expected 1`)
  await connectOther.click()
  await secondCard.waitFor({ timeout: 60_000 })
  const both = await rows()
  const names = both.map(r => r.runner).sort()
  if (JSON.stringify(names) !== JSON.stringify(['build-box', 'build-box', 'studio'])) failures.push(`the rows name ${JSON.stringify(names)}, not both runners`)
  for (const r of both) if (r.text !== `Run the tests on ${r.runner}?` && r.text !== 'Blocked: No disk left on build-box') failures.push(`the ${r.runner} row says ${JSON.stringify(r.text)}`)
  // The list splits by runner, so build-box's ask sits under its group's head.
  const heads = await page.locator('.g-needs .g-need-head').allInnerTexts()
  if (!heads.some(h => h.startsWith('On other runners'))) failures.push(`the list's heads are ${JSON.stringify(heads)}`)
  if (touches - before !== 2) failures.push(`connecting to two runners cost ${touches - before} touches, not 2`)
  if ((await needsCount(page)) !== 3) failures.push(`the Needs you counts ${await needsCount(page)}`)
  await shoot(page, 'every-runner')
  console.log('Needs You listed both runners’ asks, each row naming its runner, at one touch each')

  // An item on build-box is opened from build-box. Its Open would go to studio's terminal of the same id, so it isn't
  // offered and 1 does nothing; Enter opens its ticket's card, read from build-box.
  const blocked = page.locator('.g-needs .g-need', { hasText: 'No disk left on build-box' })
  await blocked.locator('.g-need-line').click()
  const ref = blocked.locator('.g-need-ref', { hasText: 'box-1' })
  await ref.waitFor({ timeout: 30_000 })
  const offered = await blocked.locator('.g-need-answers button').allInnerTexts()
  if (offered.length) failures.push(`build-box's blocked item offers ${JSON.stringify(offered)}, which this page can't open`)
  const link = new URL(await ref.evaluate(a => a.href)).searchParams
  if (link.get('runner') !== 'build-box' || link.get('view') !== 'board' || link.get('ticket') !== 'box-1') failures.push(`build-box's ticket links to ${link}`)
  const here = page.url()
  await page.keyboard.press('1')
  await page.waitForTimeout(300)
  if (page.url() !== here) failures.push(`1 on build-box's blocked item went to ${page.url()}`)
  await page.keyboard.press('Enter')
  await page.locator('.g-ticket-page', { hasText: 'No disk left on build-box' }).waitFor({ timeout: 30_000 })
    .catch(async () => failures.push(`Enter on build-box's item went to ${page.url()} and its card says ${JSON.stringify((await page.locator('.g-page').innerText()).slice(0, 300))}`))
  const stray = await page.locator('.g-activity .g-question button').allInnerTexts()
  if (stray.includes('Open')) failures.push("build-box's ticket offers Open, which this page can't open")
  await shoot(page, 'other-runner-ticket')
  await tab(page, 'Brief')
  await page.locator('.g-brief', { hasText: 'The image is built on build-box.' }).waitFor({ timeout: 10_000 })
    .catch(async () => failures.push(`build-box's ticket's brief says ${JSON.stringify((await page.locator('.g-page').innerText()).slice(0, 300))}`))
  await page.goBack()
  await page.locator('.g-needs').waitFor({ timeout: 30_000 })
  await listTakesKeys(page, 'the closed ticket')
  console.log("build-box's blocked item offered no Open here, and Enter opened its ticket read from build-box")

  // An answer reaches the runner the row is on, and only that one.
  const card = page.locator('.g-needs .g-need', { hasText: 'Run the tests on build-box?' })
  await card.locator('.g-need-line').click()
  await card.getByRole('button', { name: 'Allow' }).click()
  await card.waitFor({ state: 'detached', timeout: 30_000 })
  const left = await rows()
  if (left.length !== 2 || left[0].runner !== 'studio' || left[1].runner !== 'build-box') failures.push(`after answering build-box's ask the list holds ${JSON.stringify(left)}`)
  // The row goes as the answer is sent, not when the runner has it, so wait
  // for build-box's write before reading what each runner was answered.
  for (const end = Date.now() + 30_000; !second.answers().length && Date.now() < end;) await page.waitForTimeout(100)
  if (JSON.stringify(second.answers()) !== JSON.stringify(['ask-build-box allow'])) failures.push(`build-box was answered ${JSON.stringify(second.answers())}`)
  if (runner.answers().length) failures.push(`studio was answered ${JSON.stringify(runner.answers())} for build-box's ask`)
  else console.log('an answer reached build-box and not studio')

  // With the second runner offline, the first's ask stays visible on reload.
  spawnSync('/bin/kill', [String(second.pid)])
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  // The reload was on Needs you, which holds the old work page hidden behind it: connected is the work page attached, not visible.
  await atWork(page, { state: 'attached', timeout: 120_000 })
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelector('.g-needs-runner')?.textContent?.includes('build-box'), null, { timeout: 60_000 })
  // Studio's own list is read over its own connection, and may land after the note.
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 1, null, { timeout: 60_000 })
  const note = await page.locator('.g-needs-runner span').first().textContent()
  const kept = await rows()
  if (kept.length !== 1 || kept[0].runner !== 'studio') failures.push(`with build-box unreachable the list holds ${JSON.stringify(kept)}`)
  if (!(await page.locator('.g-needs-runner button', { hasText: /^(Connect|Reconnect)$/ }).count())) failures.push(`the note for the unreachable runner has no Connect button: ${note}`)
  await shoot(page, 'runner-unreachable')
  console.log(`with build-box offline, studio's ask stayed listed and the page said "${note.trim()}"`)
}

/// One runner, three workspaces (ov-871, ov-1445). The fake daemon's Main workspace has
/// twelve shells, one ask and the plan's Frosted window plane; its Billing has
/// a shell, an agent, an ask, a decision on a card, and a plan with a ticket and
/// its builder on that card. Sandbox has no terminals. The page uses the real sshd.
async function workspaceWalk(page) {
  writeFileSync(join(runner.dir, 'billing'), '')
  await openStudio(page)
  const titles = () => agentTitles(page)
  const picker = () => spaceOptions(page)
  // Needs you is every workspace's (ov-1755: the one place that lists everything waiting on the owner).
  const rows = () => page.$$eval('.g-needs .g-need .g-title', r => r.map(x => x.textContent))
  const everything = ['Run the tests on studio?', 'Run the invoice tests?', 'Which invoice format first?']
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  // Billing's agent first, then its shell: the Agents list's order (ov-1778).
  const billing = ['billing agent', 'billing shell']

  // Main is showing: its twelve shells, and nothing of Billing's.
  // The picker names each workspace and counts nothing: what waits is counted on Needs you, across them all (ov-1755).
  await waitForOptions(page, options => options.includes('Billing · Studio'))
  if (!same(await picker(), ['Main · Studio', 'Billing · Studio', 'Sandbox · Studio'])) failures.push(`the picker says ${JSON.stringify(await picker())}`)
  const main = await titles()
  if (main.length !== 12 || main.some(t => /billing/.test(t))) failures.push(`Main lists ${JSON.stringify(main)}`)

  await pickSpace(page, 'Sandbox · Studio')
  // No orchestrator and no terminals is Sandbox's first run (ov-1751 §4): the pane takes over its landing, the
  // Board. The old Terminals page and its empty-workspace notice (#pane-note) are gone from under the frame
  // (ov-1778): Sandbox's Agents list is empty and the old terminal pane stays hidden. Commands is the palette's.
  await page.waitForFunction(() => document.querySelector('.g-shell')?.getAttribute('data-pane') === 'takeover', null, { timeout: 30_000 })
  if ((await titles()).length || !(await page.locator('#pane').isHidden())) {
    failures.push(`the empty workspace lists ${JSON.stringify(await titles())} or shows the old Terminals page`)
  }
  await showNeeds(page)
  await runCommand(page, 'Commands')
  await page.locator('#workspace-commands').getByRole('button', { name: 'New Terminal', exact: true }).click()
  await page.locator('#start-work[open]').getByRole('button', { name: 'New Worktree' }).waitFor()
  await page.click('#work-done')

  await pickSpace(page, 'Main · Studio')
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 30_000 })
  if (!same(await rows(), everything)) failures.push(`Needs You lists ${JSON.stringify(await rows())} on Main`)
  // The sidebar's count is the runner's: every workspace's asks. The footer count is gone (ov-1755).
  if ((await needsCount(page)) !== 3) failures.push(`Main's Needs you counts ${await needsCount(page)}, not the fleet's 3`)
  if (await page.$('#bar-count')) failures.push('the footer still counts what needs you')
  await showPlan(page)
  // Main's one initiative has nothing moving, so the column folds it into its quiet line.
  await page.waitForFunction(() => document.getElementById('plan')?.textContent?.includes('Nothing moving: Visual language'), null, { timeout: 30_000 })
  if ((await page.textContent('#plan')).includes('Invoices')) failures.push("Main's plan shows Billing's theme")
  console.log('Main showed its twelve terminals and its plan, and Needs you every workspace\'s three items. Sandbox was on its first run, the pane over its Board and no Terminals page.')
  await shoot(page, 'workspace-main')

  // Billing: its own terminals, Needs You and plan.
  await pickSpace(page, 'Billing · Studio')
  await page.waitForFunction(() => document.querySelector('#plan')?.textContent?.includes('PDF export'), null, { timeout: 30_000 })
  const plan = await page.textContent('#plan')
  if (plan.includes('Visual language') || !plan.includes('Invoice export') || (await page.$('.plan-board'))) failures.push(`Billing's plan reads ${JSON.stringify(plan.slice(0, 200))}`)
  await planColumnWalk(page)
  // The plan's Needs You quote opened a split; with that section gone (ov-1755) there is one only if something else opened it.
  if (await page.locator('#close-split').isVisible()) await page.click('#close-split')
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 30_000 })
  if (!same(await rows(), everything)) failures.push(`Needs You lists ${JSON.stringify(await rows())} on Billing`)
  if ((await needsCount(page)) !== 3) failures.push(`Billing's Needs you counts ${await needsCount(page)}, not the fleet's 3`)
  await shoot(page, 'workspace-needs')
  await openTerminal(page, 'billing shell')
  await page.waitForSelector(LIVE, { timeout: 60_000 })
  if (!same(await titles(), billing)) failures.push(`Billing lists ${JSON.stringify(await titles())}`)
  console.log('picking Billing swapped the terminals and the plan, and opened its first terminal; Needs you still listed all three')
  await shoot(page, 'workspace-billing')

  // The workspace pick is retained when returning to the app without a deep link.
  await page.goto(origin)
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
  if (!(await pickedSpace(page)) || !same(await titles(), billing)) failures.push('the pick was not remembered')
  else console.log('the pick survived a reload')
}

/// The plan column (ov-875), on Billing's plan: its initiative with progress
/// and Next, its builder (with its ticket count) and the ticket once, in its pipeline stage, the key in monospace,
/// no Needs You section (ov-1755), a ticket opening its card, and an agent opening its terminal.
async function planColumnWalk(page) {
  const text = async sel => (await page.locator(sel).allTextContents()).map(t => t.replace(/\s+/g, ' ').trim())
  const init = await text('#plan .plan-initiative')
  if (init.length !== 1 || !init[0].includes('Invoices') || !init[0].includes('1 of 2') || !init[0].includes('Next: PDF export')) failures.push(`the initiative reads ${JSON.stringify(init)}`)
  if ((await page.getAttribute('#plan .plan-init', 'title')) !== null && (await page.getAttribute('#plan .plan-init', 'title')) === '') failures.push('the initiative has an empty title')
  const agent = (await text('#plan .plan-agent'))[0] ?? ''
  if (!agent.includes('Builder') || !agent.includes('Writing the PDF') || !agent.includes('5 min') || !agent.includes('1 pipeline ticket assigned') || agent.includes('bil-7')) failures.push(`the builder reads ${JSON.stringify(agent)}`)
  const tickets = await page.locator('#plan .plan-ticket').count()
  if (tickets !== 1) failures.push(`bil-7 is listed ${tickets} times`)
  // ov-895: the roster names the agent and counts its tickets; the ticket
  // itself is listed once, in its own pipeline stage.
  const staged = await text('#plan .plan-stage[data-stage="building"] .plan-ticket')
  if (staged.length !== 1 || !staged[0].includes('bil-7')) failures.push(`the Building stage lists ${JSON.stringify(staged)}`)
  const font = await page.locator('#plan .plan-key').first().evaluate(el => getComputedStyle(el).fontFamily)
  if (!/mono|Menlo/i.test(font)) failures.push(`the ticket's key is set in ${font}`)
  if (await page.locator('#plan hr, #plan [class*="stop" i], #plan [class*="assign" i]').count()) failures.push('the plan has a rule, Stop or Assign')
  const flat = await page.evaluate(() => [...document.querySelectorAll('#plan *')].some(el => getComputedStyle(el).borderBottomWidth !== '0px' && getComputedStyle(el).borderBottomStyle !== 'none' && el.tagName !== 'INPUT' && !el.closest('button')))
  if (flat) failures.push('something in the plan draws a rule')
  console.log('the plan column showed the initiative with its progress and Next, the builder with its one ticket, the key in monospace, and no rules')

  // The plan's Needs You section is gone (ov-1755): what waits is on Needs you alone.
  if (await page.locator('#plan .plan-need').count()) failures.push('the plan still lists what needs you')

  // A ticket opens its page; Back returns to the plan.
  await showPlan(page)
  await page.locator('#plan .plan-ticket').first().click()
  await page.waitForSelector('.g-ticket-page:not([aria-busy])', { timeout: 30_000 })
  if (!(await page.locator('.g-ticket-head').innerText()).includes('bil-7')) failures.push("the ticket's page is not bil-7's")
  await page.goBack()
  await page.locator('#plan .plan-ticket').first().waitFor()

  // An agent opens its terminal.
  await showPlan(page)
  await page.locator('#plan .plan-agent-head').first().click()
  await page.waitForFunction(() => document.querySelector('.g-sidebar .g-agent[aria-current="page"]')?.textContent.trim() === 'billing shell', null, { timeout: 30_000 })
  console.log('a ticket opened its page and the builder opened its terminal')
  await showPlan(page)
  await shoot(page, 'workspace-plan')
}

/// Needs you has the keyboard as it shows, with no click or Tab: J moves the open item and K moves it back.
async function listTakesKeys(page, how) {
  await page.locator('.g-need[data-open]').waitFor({ timeout: 30_000 })
  const open = () => page.locator('.g-need[data-open]').getAttribute('data-need')
  const first = await open()
  // The open item may be the last one, where only K moves.
  await page.keyboard.press('j')
  if ((await open()) === first) await page.keyboard.press('k')
  if ((await open()) === first) {
    failures.push(`after ${how}, J and K did nothing on Needs you; the focus is on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120))}`)
  }
}

/// A card's detail (ov-871), after `workspaceWalk`, on Billing. Needs you
/// is Glacier's (ov-1755): Enter on an item opens its ticket on the Board, and
/// its answers are the row's own; a plan's ticket opens the same page (ov-1757).
async function detailWalk(page) {
  // From a Needs You item: Enter opens its ticket.
  await showNeeds(page)
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 30_000 })
  // Loaded on it, as a person comes back to the page.
  await page.reload()
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForFunction(() => document.querySelectorAll('.g-needs .g-need').length === 3, null, { timeout: 120_000 })
  await listTakesKeys(page, 'a reload')
  await showPlan(page)
  await page.keyboard.press('g')
  await page.keyboard.press('i')
  await listTakesKeys(page, 'G then I')
  await showPlan(page)
  await page.locator('.g-sidebar').getByRole('link', { name: /Needs you/ }).click()
  await listTakesKeys(page, 'the sidebar')
  const decision = page.locator('.g-needs .g-need', { hasText: 'Which invoice format first?' })
  await decision.locator('.g-need-line').click()
  await decision.locator('.g-need-ref', { hasText: 'bil-7' }).waitFor({ timeout: 30_000 })
  // The ticket itself is drawn, on its own workspace's Board: from Billing, and from Main, which goes to Billing. Back
  // returns to Needs you in the workspace it was opened from.
  const ownBoard = await pickedSpace(page)
  for (const from of ['Billing · Studio', 'Main · Studio']) {
    await pickSpace(page, from)
    await showNeeds(page)
    const space = await pickedSpace(page)
    await decision.locator('.g-need-line').click()
    await page.keyboard.press('Enter')
    const ticket = page.locator('.g-ticket-page:not([aria-busy])')
    await ticket.waitFor({ timeout: 30_000 }).catch(() => {})
    let drawn = await page.locator('.g-page').innerText()
    await tab(page, 'Brief')
    drawn += await page.locator('.g-page').innerText()
    await page.goBack()
    for (const word of ['bil-7', 'Invoice export', 'Customers download an invoice as a file.', 'A PDF opens in Preview']) {
      if (!drawn.includes(word)) failures.push(`Enter on bil-7's question from ${from} went to ${page.url()} and drew ${JSON.stringify(drawn.slice(0, 300))}`)
    }
    await page.waitForFunction(id => document.querySelector('.g-shell').dataset.workspace === id, ownBoard, { timeout: 30_000 })
      .catch(() => failures.push(`bil-7 opened from ${from} in another workspace than its own`))
    await shoot(page, `needs-ticket-${from.split(' ')[0].toLowerCase()}`)
    await page.goBack()
    await page.locator('.g-needs').waitFor({ timeout: 30_000 })
    await page.waitForFunction(id => document.querySelector('.g-shell').dataset.workspace === id, space, { timeout: 30_000 })
      .catch(() => failures.push(`Back from bil-7 didn't return to ${from}`))
  }
  await pickSpace(page, 'Billing · Studio')

  // From a ticket on the plan: its page, its words, its answer, a note.
  await showPlan(page)
  const ticket = page.locator('#plan .plan-ticket', { hasText: 'bil-7' })
  await ticket.waitFor({ timeout: 30_000 })
  await ticket.click()
  await page.waitForSelector('.g-ticket-page:not([aria-busy]) .g-act-line', { timeout: 30_000 })
  await page.locator('.g-activity .g-question').waitFor({ timeout: 10_000 }).catch(() => failures.push('the ticket’s question is not on its page'))
  let sheet = await page.locator('.g-ticket-page').innerText()
  await tab(page, 'Brief')
  sheet += await page.locator('.g-ticket-page').innerText()
  await tab(page, 'Activity')
  for (const word of ['bil-7', 'Invoice export', 'In progress', 'Customers download an invoice as a file.', 'A PDF opens in Preview', 'PDF or CSV first?'])
    if (!sheet.includes(word)) failures.push(`the ticket's page lacks ${JSON.stringify(word)}`)
  if (!(await page.locator('.g-activity .g-question').getByRole('button', { name: 'PDF' }).count())) failures.push("the ticket's question has no PDF button")
  await shoot(page, 'workspace-detail')
  // No agent works it here, so what is typed is a note.
  await page.locator('.g-ticket-composer textarea').fill('Looks right')
  await page.keyboard.press('Enter')
  await waitForFile(join(runner.dir, 'notes'), '6 Looks right')
  await page.goBack()
  await page.goBack()
  await page.goBack()
  await ticket.waitFor({ timeout: 30_000 })
  console.log('Enter on a Needs you item opened its ticket; a plan ticket opened its page, and what was typed there reached the runner')

  // Answered on Needs you: the row's own answer reaches the runner, and the row goes without a read.
  // The list is read again after the answer, and brings a blocked agent with it.
  writeFileSync(join(runner.dir, 'blocked'), '')
  await showNeeds(page)
  await decision.locator('.g-need-line').click()
  await decision.getByRole('button', { name: 'PDF' }).click()
  await waitForFile(join(runner.dir, 'notes'), '4 PDF')
  await decision.waitFor({ state: 'detached', timeout: 30_000 })
  const blocked = page.locator('.g-needs .g-need', { hasText: 'No disk left on studio' })
  await blocked.waitFor({ timeout: 30_000 })
  if ((await needsCount(page)) !== 3) failures.push(`after the answer Needs you counts ${await needsCount(page)}, not 3`)
  console.log('the PDF answer on Needs you reached the runner and its row went')

  // The app's own tick moves the ages while the screen stays open: three days later by the page's clock, with nothing new
  // from the runner, the blocked agent's age says so.
  const age = blocked.locator('.g-age')
  await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 3 * 86_400_000; window.realNow = real })
  const was = await age.innerText()
  await page.waitForFunction(([id, was]) => document.querySelector(`.g-need[data-need="${id}"] .g-age`)?.textContent !== was,
    [await blocked.getAttribute('data-need'), was], { timeout: 30_000 }).catch(() => failures.push(`an age stayed ${JSON.stringify(was)} for three days`))
  await page.evaluate(() => { Date.now = window.realNow })

  // The blocked agent is in Billing. From Main, its Open goes to its terminal there.
  const billing = await pickedSpace(page)
  await pickSpace(page, 'Main · Studio')
  await showNeeds(page)
  await blocked.locator('.g-need-line').click()
  await blocked.getByRole('button', { name: 'Open' }).waitFor({ timeout: 30_000 })
  await page.keyboard.press('1')
  await page.waitForFunction(() => document.querySelector('.g-sidebar .g-agent[aria-current="page"]')?.textContent.trim() === 'billing shell', null, { timeout: 30_000 })
    .catch(() => failures.push(`Open from Main went to ${page.url()}, not Billing's shell`))
  if ((await pickedSpace(page)) !== billing) failures.push("Open from Main didn't go to Billing")
  rmSync(join(runner.dir, 'blocked'))
  console.log('Enter drew the ticket from its own workspace and from Main, and Open went from Main to a terminal in Billing')
  await openTerminal(page, 'billing shell')
}

/// Two agents on one ticket (ov-1757): a `terminal=` link to either opens the ticket's page on that one, with its
/// terminal; a reload keeps it, the other's row goes to it, and the ticket alone shows the newest.
async function severalAgents(page) {
  writeFileSync(join(runner.dir, 'several'), '')
  const connect = async () => {
    await statusSays(page, 'Connect to studio')
    await page.click('#status-action')
    await page.waitForSelector('.g-ticket-page:not([aria-busy])', { timeout: 120_000 })
  }
  const shows = async (what, title, tab) => {
    await page.waitForFunction(([title, tab]) => document.querySelector('.g-ticket-page')?.dataset.tab === tab
      && document.querySelector('.g-sidebar .g-agent[aria-current="page"] .ui-sidebar-label')?.textContent === title, [title, tab], { timeout: 30_000 })
      .catch(async () => failures.push(`${what} went to ${page.url()}, at ${JSON.stringify(await page.locator('.g-sidebar .g-agent[aria-current="page"]').allInnerTexts())}`))
    if (tab === 'terminal') await page.locator('.g-term .xterm').waitFor({ timeout: 30_000 }).catch(() => failures.push(`${what} drew no terminal`))
  }
  for (const [title, terminal] of [['billing shell', BILLING_TERMINALS[0]], ['billing agent', BILLING_TERMINALS[1]]]) {
    await page.goto(`${origin}/?workspace=${BILLING}&terminal=${terminal}`)
    await connect()
    await shows(`a link to ${title}`, title, 'terminal')
    await page.reload()
    await connect()
    await shows(`a reload on ${title}`, title, 'terminal')
  }
  // From the older one to the newest by its row.
  await page.goto(`${origin}/?workspace=${BILLING}&view=board&ticket=bil-7&agent=${BILLING_TERMINALS[0]}`)
  await connect()
  await shows('a link to the ticket on billing shell', 'billing shell', 'activity')
  await page.locator('.g-sidebar .g-agent', { hasText: 'billing agent' }).click()
  await shows('the other agent’s row', 'billing agent', 'activity')
  await page.goto(`${origin}/?workspace=${BILLING}&view=board&ticket=bil-7`)
  await connect()
  await shows('the ticket alone', 'billing agent', 'activity')
  await shoot(page, 'several-agents')
  rmSync(join(runner.dir, 'several'))
  console.log('each of two agents on a ticket opened from its link and its row, and the ticket alone showed the newest')
}

/// Rows open what they name (ov-1894): an asking agent's row opens its ask, from the Board and from Needs you; a
/// review's button opens the ticket's changes; and on a phone the Landings tab is lit on Landings. Each step records
/// its failure and goes on, so one run shows all of them.
async function rowsOpen(page) {
  writeFileSync(join(runner.dir, 'rows'), '')
  await page.goto(origin)
  await statusSays(page, 'Connect to studio')
  await page.click('#status-action')
  await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
  await pickSpace(page, 'Billing · Studio')
  const asking = page.locator('.g-sidebar .g-agent', { hasText: 'bil-7 builder' })
  const ask = page.locator('.g-needs .g-need[data-open]', { hasText: 'Run the invoice tests?' })
  const other = page.locator('.g-needs .g-need', { hasText: 'Ready for review' })
  const opensAsk = async (from, name) => {
    await asking.click()
    await ask.waitFor({ timeout: 10_000 })
      .catch(async () => failures.push(`an asking agent clicked from ${from} drew ${JSON.stringify((await page.locator('.g-page').innerText()).slice(0, 200))}`))
    await shoot(page, name)
  }
  await showBoard(page)
  await page.locator('.g-board').first().waitFor({ timeout: 30_000 })
  await opensAsk('the Board', 'agent-ask-from-board')
  // From Needs you, with another item open.
  await showNeeds(page)
  await other.locator('.g-need-line').click()
  await opensAsk('Needs you', 'agent-ask-from-needs')

  await showNeeds(page)
  // Needs you drops a second press in one place this soon after the first (a double click), so wait that out.
  await page.waitForTimeout(600)
  await other.locator('.g-need-line').click()
  await shoot(page, 'review-item')
  const changes = other.getByRole('button', { name: 'Review Changes' })
  if (await changes.waitFor({ timeout: 10_000 }).then(() => true, () => false)) {
    await changes.click()
    await page.locator('.g-changes .review-diff', { hasText: 'fn write_the_pdf()' }).waitFor({ timeout: 30_000 })
      .catch(async () => failures.push(`Review Changes went to ${page.url()} and drew ${JSON.stringify((await page.locator('.g-page').innerText()).slice(0, 300))}`))
    const at = new URL(page.url()).searchParams
    if (at.get('view') !== 'board' || at.get('tab') !== 'changes') failures.push(`the changes are at ${page.url()}`)
    await shoot(page, 'review-changes')
    await page.goBack()
    await other.waitFor({ timeout: 30_000 }).catch(() => failures.push(`Back from the changes went to ${page.url()}`))
  } else failures.push('a Ready for review item has no button to its changes')

  await page.setViewportSize({ width: 390, height: 844 })
  const tabs = page.locator('.g-tabbar')
  await tabs.getByRole('link', { name: 'Landings' }).click()
  await page.waitForTimeout(1_000)
  await shoot(page, 'phone-landings')
  const lit = await tabs.locator('[aria-current="page"]').allInnerTexts()
  if (lit.join() !== 'Landings') failures.push(`on the phone's Landings the lit tabs are ${JSON.stringify(lit)}`)
  else console.log('an asking agent opened its ask, a review opened its changes, and the phone lit Landings on Landings')
  await page.setViewportSize({ width: 1280, height: 800 })
}

/// Stopped work (ov-1896): the failed stu-9 and exited stu-7 builders are listed with their state, stu-7 restarts
/// and stu-9's refusal is said; the pane says the orchestrator ended and restarts it, and where there is none,
/// starts one with the agent picked. Each step records its failure and goes on.
async function stoppedWork(page) {
  writeFileSync(join(runner.dir, 'stopped'), '')
  const open = async () => {
    await page.goto(origin)
    await statusSays(page, 'Connect to studio')
    await page.click('#status-action')
    await page.waitForSelector('.g-sidebar .g-agent', { timeout: 120_000 })
    await pickSpace(page, 'Main · Studio')
  }
  const row = title => page.locator('.g-sidebar .g-agent', { hasText: title })
  const pane = page.locator('.g-pane')
  const send = pane.getByRole('button', { name: 'Send' })
  const seat = pane.locator('.g-seat')
  const seen = (locator, why) => locator.waitFor({ timeout: 10_000 }).then(() => true, () => (failures.push(why), false))
  const gone = (locator, why) => locator.waitFor({ state: 'detached', timeout: 10_000 }).then(() => true, () => (failures.push(why), false))
  const press = (button, why) => button.click({ timeout: 10_000 }).then(() => true, () => (failures.push(why), false))
  await open()

  for (const [title, state] of [['stu-9 builder', 'Failed'], ['stu-7 builder', 'Exited']]) {
    await seen(row(title).filter({ hasText: state }), `the sidebar has no ${title} row saying ${state}: ${JSON.stringify(await agentTitles(page))}`)
  }
  await seen(seat.getByText('The orchestrator has ended.'), `with the orchestrator ended the pane says ${JSON.stringify((await pane.innerText()).slice(0, 300))}`)
  await pane.locator('textarea').fill('Are you there?')
  if (!(await send.isDisabled())) failures.push('Send is on with the orchestrator ended')
  // An image alone would turn Send on too (ov-1895), so the words come out for a moment.
  await pane.locator('textarea').fill('')
  await pane.locator('.g-composer input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.alloc(64) })
  await seen(pane.locator('.g-waiting'), 'an image could not be attached with the orchestrator ended')
  if (!(await send.isDisabled())) failures.push('Send is on for an image alone with the orchestrator ended')
  await pane.locator('.g-waiting button').click()
  await pane.locator('textarea').fill('Are you there?')
  await shoot(page, 'stopped')

  if (await press(page.getByRole('button', { name: 'Restart stu-7 builder' }), 'the exited stu-7 row has no Restart')) {
    await waitForFile(join(runner.dir, 'restarted'), 'stu-7 builder')
    await gone(row('stu-7 builder').filter({ hasText: 'Exited' }), 'stu-7 still says Exited after its restart')
  }
  if (await press(page.getByRole('button', { name: 'Restart stu-9 builder' }), 'the failed stu-9 row has no Restart')) {
    await seen(page.locator('.g-sb-refused', { hasText: 'The terminal’s state changed.' }), 'a refused restart of stu-9 said nothing')
    await shoot(page, 'stopped-refused')
  }
  if (await press(seat.getByRole('button', { name: 'Restart the orchestrator' }), 'the pane offers no Restart')) {
    await waitForFile(join(runner.dir, 'restarted'), 'seat')
    await gone(seat, 'the pane still says the orchestrator has ended after its restart')
    if (await send.isDisabled()) failures.push('Send stayed off after the orchestrator was restarted')
  }

  writeFileSync(join(runner.dir, 'seat-gone'), '')
  await open()
  await seen(seat.getByText('This workspace has no orchestrator.'), `with no orchestrator the pane says ${JSON.stringify((await pane.innerText()).slice(0, 300))}`)
  await shoot(page, 'no-orchestrator')
  // Waited for: the screenshots resize the window, and the pane is drawn anew after.
  const picked = await seat.getByRole('combobox', { name: 'Agent' }).selectOption({ label: 'Codex' }, { timeout: 10_000 })
    .then(() => true, () => (failures.push('the pane offers no agent to start with'), false))
  if (picked && (await press(seat.getByRole('button', { name: 'Start Orchestrator' }), 'the pane offers no Start'))) {
    await waitForFile(join(runner.dir, 'started'), 'codex')
    await gone(seat, 'the pane still says there is no orchestrator after starting one')
    console.log('stopped agents were listed and restarted, and the pane restarted and started the orchestrator')
  }
}

await appWalk(async () => {
  const page = await enrolled()
  await everyRunner(page)
  await workspaceWalk(page)
  await detailWalk(page)
  await severalAgents(page)
  await rowsOpen(page)
  await stoppedWork(page)
})
