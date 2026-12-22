// The steps of a workday on a real runner, once, for the hosted walk
// (workday-part.mjs, through sshd and two runners) and for this computer's own
// core (local-core-part.mjs, through `farcooler web`): a ticket's agent started
// on a checkout, its trouble and its hand-overs, the answer it waits for, its
// diff, and its landing. A step that fails throws.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { mod, runCommand, showNeeds, terminalRows } from './frame-steps.mjs'

export const wait = { timeout: 30_000 }
export const assert = (ok, message) => { if (!ok) throw new Error(message) }
export const CONNECTED = /^Connected directly$/
export const LIVE = '.g-term-host .terminal-host[data-attached="true"]'
export const writerStatus = tab => tab.locator('.terminal-writer:not([hidden])')
/// What is typed goes to the runner: the terminal says so over its screen, and draws no writer bar then.
export const typingHere = root => root.locator('.g-term[data-typing]').waitFor(wait)
/// An agent's page has two tabs: its Activity, with a message to it, and its Terminal (ov-1760).
export const showTab = (page, name) => page.locator('.g-ticket-page').getByRole('tab', { name, exact: true }).click()
const draftBox = page => page.locator('.g-ticket-activity textarea')
const titled = (page, title) => page.locator('#g-terminal-name').filter({ hasText: title }).waitFor(wait)
const stated = (page, state) => page.locator('.g-ticket-page .g-ticket-state').filter({ hasText: state }).waitFor(wait)
export const newTerminal = page => page.getByRole('dialog', { name: 'New Terminal' })

/// New Terminal, on the workday repository's Review checkout.
export async function chooseCheckout(page) {
  const work = newTerminal(page)
  await runCommand(page, 'New Terminal')
  await work.getByLabel('Repository').selectOption({ label: 'workday' })
  const worktree = work.getByLabel('Worktree', { exact: true })
  const checkout = await worktree.locator('option').filter({ hasText: 'Review checkout' }).getAttribute('value')
  await worktree.selectOption(checkout)
}

/// Start Codex on the checkout. Answers the terminal the address then names.
export async function startAgent(page) {
  const work = newTerminal(page)
  await chooseCheckout(page)
  await work.getByLabel('Terminal Type').selectOption('codex')
  await work.getByRole('button', { name: 'Start Terminal' }).click()
  await work.waitFor({ state: 'hidden', ...wait })
  await titled(page, /^Codex$/)
  const started = new URL(page.url()).searchParams.get('terminal')
  assert(started, 'the new agent was selected')
  console.log('selected a checkout and started Codex')
  return started
}

/// tmux's inventory goes and comes back, in the fixture runner's folder `dir`, under one connection.
export async function tmuxOutage(page, dir) {
  // Keep a live tmux pane so the runner has an inventory to read on each poll.
  const inventoryUnavailable = join(dir, 'tmux-inventory-unavailable')
  writeFileSync(inventoryUnavailable, '')
  try {
    await page.locator('#runtime-health').filter({ hasText: /^Runner degraded\. Check tmux on this runner\.$/ }).waitFor({ ...wait, state: 'attached' })
    await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
  } finally {
    unlinkSync(inventoryUnavailable)
  }
  await page.locator('#runtime-health').filter({ hasText: /^Runner healthy$/ }).waitFor({ ...wait, state: 'attached' })
  console.log('runner health showed tmux degradation and recovery on the same connection')
}

/// Recover the fixture's lost agent. Answers its address, with its terminal in front and this tab its writer.
export async function recoverLost(page, started, shoot) {
  // Back from tmux's outage the Agents list reads the runner again: Codex is listed (ov-1778).
  await terminalRows(page).filter({ hasText: 'Codex' }).waitFor(wait)
  // A lost terminal is one line under Agents, and its sheet lists it (ov-1778).
  const sidebar = page.locator('#lost-sheet')
  const lost = sidebar.getByRole('link', { name: 'Lost workday agent', exact: true })
  await page.locator('[data-stop="lost"]').click()
  await lost.waitFor(wait)
  await shoot(page, 'workday-lost-terminal')
  await lost.click()
  await stated(page, /^Lost$/)
  await page.locator('[data-stop="lost"]').click()
  await sidebar.getByRole('button', { name: 'Recover Lost workday agent', exact: true }).click()
  // Recover closes the sheet: the recovered terminal opens on the page, not under it (ov-1778).
  await sidebar.waitFor({ state: 'hidden', ...wait })
  await stated(page, /^Running$/)
  await titled(page, /^Lost workday agent$/)
  const terminalUrl = page.url()
  assert(new URL(terminalUrl).searchParams.get('terminal') !== started, 'recovery selected the recovered agent')
  await draftBox(page).waitFor(wait)
  await showTab(page, 'Terminal')
  await page.waitForSelector(LIVE, wait)
  await typingHere(page)
  console.log('recovered a lost terminal')
  return terminalUrl
}

/// A second tab on the same terminal, opened by `open(tab, url)`, reads it and can't write.
export async function secondTab(context, terminalUrl, open) {
  const notice = 'Another client is writing to this terminal.'
  const viewer = await context.newPage()
  try {
    await open(viewer, terminalUrl)
    await showTab(viewer, 'Terminal')
    await viewer.waitForSelector(LIVE, wait)
    await writerStatus(viewer).getByText(notice, { exact: true }).waitFor(wait)
    await writerStatus(viewer).getByText('Viewer', { exact: true }).waitFor(wait)
  } finally {
    await viewer.close()
  }
  console.log('a second tab was read-only')
}

/// The Mac's persistent input pipe takes the terminal over, and the browser keeps its draft message.
export async function nativeTakeover(page, terminalUrl, cli, runtime) {
  // Exercise the explicit takeover used by the Mac's persistent input pipe.
  const terminal = new URL(terminalUrl).searchParams.get('terminal')
  const nativeEnv = { ...process.env, FARCOOLER_HOME: runtime }
  const native = spawn(cli, ['terminal', 'input', terminal], {
    env: nativeEnv, stdio: ['pipe', 'ignore', 'inherit'],
  })
  const nativeExited = once(native, 'exit')
  try {
    const marker = 'native-writer-check'
    await showTab(page, 'Activity')
    await draftBox(page).fill('keep this draft')
    await showTab(page, 'Terminal')
    await page.waitForSelector(LIVE, wait)
    native.stdin.write('take-over\n' + Buffer.from(marker).toString('hex') + '\n')
    const deadline = Date.now() + wait.timeout
    let screen = ''
    while (!screen.includes(marker) && Date.now() < deadline) {
      screen = execFileSync(cli, ['terminal', 'screen', terminal], { env: nativeEnv, encoding: 'utf8' })
      if (!screen.includes(marker)) await new Promise(done => setTimeout(done, 100))
    }
    assert(screen.includes(marker), 'native input reached tmux while the browser held its lease')

    const displaced = 'Another client took over this terminal.'
    await writerStatus(page).getByText(displaced, { exact: true }).waitFor(wait)
    await showTab(page, 'Activity')
    assert(await draftBox(page).inputValue() === 'keep this draft', 'the takeover kept the browser draft')
    await showTab(page, 'Terminal')
    await page.waitForSelector(LIVE, wait)
  } finally {
    native.stdin.end()
    const [code] = await nativeExited
    assert(code === 0, 'the native input channel closed cleanly')
  }
  console.log('the native input pipe took over and the browser kept its draft')
}

/// Answer the agent's question on Needs you.
export async function answerNeed(page) {
  await showNeeds(page)
  // A row of the runner in front: its id carries no runner before a bar (Glacier's Needs you, ov-1755).
  const decision = page.locator('.g-needs .g-need:not([data-need*="|"])').filter({ hasText: 'Run the deployment checks?' })
  await decision.locator('.g-need-line').click(wait)
  await decision.getByRole('button', { name: 'Run checks', exact: true }).click()
  await decision.waitFor({ state: 'detached', ...wait })
  console.log('answered Needs you')
}

/// Review the ticket in review from Needs you (ov-2032): its item's Review Changes opens the ticket's Changes, the
/// checkout's committed diff, and Approve there moves it to Done, which takes it off Needs you.
export async function reviewChanges(page) {
  await showNeeds(page)
  const item = page.locator('.g-needs .g-need:not([data-need*="|"])').filter({ hasText: 'Ready for review: Prepare the deployment' })
  await item.locator('.g-need-line').click(wait)
  await item.getByRole('button', { name: 'Review Changes', exact: true }).click(wait)
  const changes = page.locator('.g-changes')
  await changes.locator('.review-diff').filter({ hasText: 'Verified deployment plan' }).waitFor(wait)
  assert(new URL(page.url()).searchParams.get('tab') === 'changes', `the diff is the ticket's Changes, at ${page.url()}`)
  assert(await page.locator('dialog[open], [role="dialog"]').count() === 0, 'nothing is stacked over the diff')
  await changes.getByRole('button', { name: 'Approve', exact: true }).click(wait)
  await changes.getByRole('status').filter({ hasText: /^Approved\. .+ is done\.$/ }).waitFor(wait)
  await showNeeds(page)
  await item.waitFor({ state: 'detached', ...wait })
  console.log('read the committed diff from Needs you and approved it')
}

/// ⌘K finds the runner's ticket by words of its title, then by its key, and opens it (ov-1897).
export async function findTicket(page, shoot) {
  const palette = page.getByRole('dialog').filter({ has: page.locator('.ui-palette-input') })
  const option = palette.getByRole('option').filter({ hasText: 'Deployment decision' }).and(palette.locator(':has(.ui-row-id)'))
  async function open(query) {
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
    await page.keyboard.press(`${mod}+k`)
    // Typed once the box has the focus, so no key is lost to the page behind it.
    await palette.locator('.ui-palette-input:focus').waitFor(wait)
    await page.keyboard.type(query)
    await option.first().waitFor(wait).catch(async error => {
      const input = palette.locator('.ui-palette-input')
      const list = palette.getByRole('listbox')
      const state = `typed “${await input.inputValue()}”, loading ${await list.getAttribute('aria-busy') ?? 'false'}, listed: ${await list.innerText()}`
      throw new Error(`⌘K listed no ticket for “${query}” (${state})`, { cause: error })
    })
  }
  // The ticket opens on its page, under the address that names it.
  async function opens(key) {
    await page.keyboard.press('Enter')
    await page.locator('.ui-palette-input').waitFor({ state: 'detached' })
    const ticket = page.locator('#g-page .g-ticket-page')
    await ticket.getByRole('heading', { name: 'Deployment decision', exact: true }).waitFor(wait)
    assert(new URL(page.url()).searchParams.get('ticket') === key, `the address names ${key}: ${page.url()}`)
    await ticket.locator('.g-crumb').click()
    await ticket.waitFor({ state: 'hidden', ...wait })
    assert(!new URL(page.url()).searchParams.has('ticket'), `the Board’s crumb left the ticket: ${page.url()}`)
  }
  await open('decision deploy')
  const key = (await option.first().locator('.ui-row-id').innerText()).trim()
  await shoot(page, 'workday-search-ticket')
  await opens(key)
  await open(key.toUpperCase())
  await opens(key)
  console.log(`⌘K found ${key} by its title and by its key, and opened it`)
}

/// Follow the landing on Landings (ov-1759), as the runner in `dir` moves it.
export async function followLanding(page, dir) {
  await page.getByRole('link', { name: 'Landings', exact: true }).click()
  await page.locator('.g-landings .ui-empty').waitFor(wait)
  writeFileSync(join(dir, 'open-landing'), '')
  const gate = page.locator('.g-landing-row[data-gate]')
  const now = word => gate.locator('[aria-current="step"]').filter({ hasText: word }).waitFor(wait)
  await now('Tests')
  writeFileSync(join(dir, 'advance-landing'), '')
  await now('CI')
  console.log('followed the runner’s landing through its gate on Landings')
}

/// The walk's own environment for the CLI: the agent session that runs a gate sets FARCOOLER_WORKSPACE and friends,
/// which would point the CLI at a workspace the walk's runner doesn't have (ov-1952). Only FARCOOLER_HOME is the walk's.
function sessionFreeEnv(runtime) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FARCOOLER_')))
  return { ...env, FARCOOLER_HOME: runtime }
}

/// The Plan over a real runner (ov-1758): two tickets made and moved to To Do at the runner come up in Next with no
/// reload, Reorder opens the board's drag dialog, and the order a drag leaves is the Plan's.
export async function orderPlan(page, cli, runtime) {
  const farcooler = (...args) => {
    const { status, stdout, stderr } = spawnSync(cli, args, { env: sessionFreeEnv(runtime), encoding: 'utf8', timeout: 30_000 })
    assert(status === 0, `farcooler ${args.join(' ')}: ${stdout}${stderr}`)
    return stdout
  }
  await page.getByRole('link', { name: 'Plan', exact: true }).click()
  await page.locator('.g-plan-head[data-section="next"]').waitFor(wait)
  for (const title of ['First in the line', 'Second in the line']) {
    const made = JSON.parse(farcooler('task', 'create', '--json', '--title', title))
    farcooler('task', 'set', made.task?.key ?? made.key, '--status', 'todo')
  }
  const row = title => page.locator('.g-plan-row', { hasText: title })
  const order = () => page.locator('.g-plan-row').evaluateAll(rows => rows.map(r => r.innerText).filter(t => t.includes('in the line')).map(t => t.includes('First') ? 'first' : 'second').join())
  await row('First in the line').waitFor(wait)
  await row('Second in the line').waitFor(wait)
  const before = await order()
  await page.getByRole('button', { name: 'Reorder', exact: true }).click()
  const dialog = page.locator('#plan-list[open]')
  const ticket = title => dialog.locator('.plan-ticket', { hasText: title })
  const [first, second] = before === 'first,second' ? ['First in the line', 'Second in the line'] : ['Second in the line', 'First in the line']
  await ticket(second).waitFor(wait)
  await ticket(second).dragTo(ticket(first), { targetPosition: { x: 20, y: 2 } })
  const swapped = before.split(',').reverse().join()
  await dialog.locator('#plan-list-close').click()
  for (let i = 0; i < 100 && await order() !== swapped; i++) await page.waitForTimeout(100)
  assert(await order() === swapped, `the drag left ${await order()}, not ${swapped}`)
  console.log('two tickets came up in the Plan’s Next as they were queued, and a drag in Reorder’s dialog changed their order there')
}

/// On a tablet, the orchestrator open over the page never covers what is opened next (ov-2038): Board, then a ticket,
/// each pressed with the sheet open, each opens and leaves the sheet closed.
export async function sheetGivesWay(page, shoot) {
  const size = page.viewportSize()
  await page.setViewportSize({ width: 834, height: 1194 })
  const mode = kind => page.locator(`.g-shell[data-pane="${kind}"]`).waitFor(wait)
  await mode('docked')
  await page.getByRole('button', { name: 'Fold the orchestrator' }).click()
  await mode('collapsed')
  const open = async () => {
    await page.getByRole('button', { name: 'Open the orchestrator' }).click()
    await mode('overlay')
  }
  const rail = name => page.locator('.g-sidebar').getByRole('link', { name })
  await rail('Plan').click()
  await open()
  await shoot(page, 'workday-tablet-sheet')
  await rail('Board').click()
  await mode('collapsed')
  const ticket = page.locator('#g-page .g-ticket').first()
  await ticket.waitFor(wait)
  await open()
  await ticket.click({ position: { x: 80, y: 20 } })
  await mode('collapsed')
  await page.locator('#g-page .g-ticket-page').waitFor(wait)
  await shoot(page, 'workday-tablet-ticket')
  await open()
  await page.getByRole('button', { name: 'Dock the orchestrator' }).click()
  await mode('docked')
  // Beside it the ticket has a phone's head, with no crumb; at the walk's own width it is back.
  await page.setViewportSize(size)
  await page.locator('#g-page .g-ticket-page .g-crumb').click()
  console.log('on a tablet the open orchestrator gave way to the Board and to a ticket')
}
