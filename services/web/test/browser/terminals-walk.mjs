// New shell and agent terminals on a runner, each read back through the
// runner's own CLI (ov-1491). The hosted workday (workday-part.mjs)
// walks them on each of its two runners.

import { execFileSync } from 'node:child_process'

import { terminalRows } from './frame-steps.mjs'
import { filledButtons } from './shell-audit.mjs'

/// New shell and agent terminals, and restarting one that exited and the
/// workspace's orchestrator (ov-1491). Everything the browser claims is read
/// back through the runner's own CLI. The scenarios stand alone, so one
/// failing doesn't hide the others. `agents` adds the two that start an agent.
export async function terminalsWalk({ page, runtime, label, agents, chooseCheckout, work, assert, wait, cli: binary, shoot, failures }) {
  const env = { ...process.env, FARCOOLER_HOME: runtime }
  const cli = (...args) => execFileSync(binary, args, { env, encoding: 'utf8' })
  const listed = () => JSON.parse(cli('--json', 'worktree', 'list')).worktrees
  const pane = id => listed().flatMap(tree => tree.terminals).find(t => t.id === id)
  /// Waits for `ready`. `saw`, if given, says in the failure what was there instead.
  const eventually = async (what, ready, saw) => {
    const deadline = Date.now() + wait.timeout
    while (!ready()) {
      if (Date.now() > deadline) throw new Error(`timed out: ${what}${saw ? `, not ${saw()}` : ''}`)
      await new Promise(resolve => setTimeout(resolve, 200))
    }
  }
  const state = word => page.locator('.g-ticket-page .g-ticket-state').filter({ hasText: new RegExp(`^${word}$`) }).waitFor(wait)
  /// The terminal the address names, by its short ID (ov-1885), as the runner lists it.
  const selected = () => {
    const word = new URL(page.url()).searchParams.get('terminal')
    return word && (listed().flatMap(tree => tree.terminals).find(t => t.id.endsWith(word))?.id ?? word)
  }
  const attached = '.g-term-host .terminal-host[data-attached="true"]:visible'
  const onPage = page.getByRole('main', { name: 'Page', exact: true })
  /// What the runner reports of a terminal, for a failure to name.
  const reported = id => pane(id)?.state ?? 'not listed'
  /// Keystrokes and Return in the page's terminal.
  async function typeIn(keys) {
    const live = onPage.locator(attached)
    await live.waitFor(wait)
    await onPage.locator('.g-term[data-typing]').waitFor(wait)
    await live.click()
    await page.keyboard.type(keys)
    await page.keyboard.press('Enter')
  }
  /// The same, read off the runner's screen. For a process that stays: one that exits can lose its last lines from
  /// the screen (`typeAndExit`).
  async function typeAndSee(id, keys, expected) {
    await typeIn(keys)
    let screen = ''
    await eventually(`the runner's screen shows ${expected}`, () => (screen = cli('terminal', 'screen', id)).includes(expected),
      () => `${JSON.stringify(screen.trim().slice(-400))}, with the terminal ${reported(id)}`)
  }
  /// Keystrokes that end the process: waits for the runner to report the exit, then finds `expected` in what the pane
  /// kept, history included. Not on the screen (ov-1808): tmux writes "Pane is dead" on the pane's bottom row, and
  /// when the page hears of the exit it lets the pane go and gives it back its size from before, which is shorter.
  /// tmux keeps the bottom rows, so the output above them goes into history, and only a read before that finds it.
  async function typeAndExit(id, keys, expected) {
    await typeIn(keys)
    await eventually('the runner reports the process exited', () => reported(id) === 'exited', () => `“${reported(id)}”`)
    const kept = cli('terminal', 'read', id, '--lines', '200')
    assert(kept.includes(expected), `the exited terminal kept ${JSON.stringify(kept.trim().slice(-400))}, not ${expected}`)
  }
  async function openNew(type, model) {
    // Off whatever screen the last step left (Plan): a terminal's row, when the runner has one listed. A runner whose
    // only terminal is lost lists none, as the Agents list leaves lost terminals to their sheet (ov-1778).
    if (await terminalRows(page).count()) await terminalRows(page).first().click()
    const had = new Set(listed().flatMap(tree => tree.terminals.map(t => t.id)))
    await chooseCheckout()
    await work.getByLabel('Terminal Type').selectOption(type)
    if (model) await work.getByLabel('Model', { exact: true }).selectOption(model)
    await work.getByRole('button', { name: 'Start Terminal' }).click()
    await work.waitFor({ state: 'hidden', ...wait })
    await eventually('the new terminal was selected', () => selected() && !had.has(selected()))
    await state('Running')
    return selected()
  }
  async function scenario(name, run) {
    try {
      await run()
      console.log(`workday: ${label}: ${name}`)
    } catch (e) {
      await shoot(page, `workday-failed-${name.split(' ')[0]}`)
      failures.push(`workday: ${label}: ${name}: ${e.message.replace(/\s+/g, ' ').slice(0, 600)}`)
      if (await work.isVisible()) await work.getByRole('button', { name: 'Done' }).click()
    }
  }

  let shell
  await scenario('opened a shell in a chosen worktree and typed in it', async () => {
    shell = await openNew('shell')
    const checkout = listed().find(tree => tree.terminals.some(t => t.id === shell))
    assert(JSON.stringify(checkout).includes('workday-review'), 'the shell opened in the chosen worktree')
    await typeAndSee(shell, "printf 'typed-%d\\n' 42", 'typed-42')
  })

  await scenario('restarted a shell whose process exited, in place', async () => {
    if (!shell) shell = await openNew('shell')
    const { epoch } = pane(shell)
    await typeAndExit(shell, "printf 'leaving-%d\\n' 6; exit", 'leaving-6')
    await state('Exited')
    await shoot(page, 'workday-restart-exited')
    // Restart Terminal is the screen's one primary action, at every width.
    const size = page.viewportSize()
    for (const width of [320, 768, 1280]) {
      await page.setViewportSize({ width, height: size.height })
      const filled = JSON.stringify(await filledButtons(page))
      assert(filled === '["#terminal-recover Restart Terminal"]', `filled buttons at ${width}px: ${filled}`)
    }
    await page.setViewportSize(size)
    await page.getByRole('button', { name: 'Restart Terminal', exact: true }).click()
    await state('Running')
    assert(selected() === shell, 'the same terminal stayed selected')
    await eventually('a new epoch', () => pane(shell).epoch > epoch)
    await typeAndSee(shell, "printf 'again-%d\\n' 49", 'again-49')
  })

  if (!agents) return

  await scenario('started Claude Code with a chosen model', async () => {
    const agent = await openNew('claude', 'sonnet')
    assert(pane(agent).program === 'claude:sonnet', `launched ${pane(agent).program}`)
    await page.locator('#g-terminal-name').filter({ hasText: /^Claude Code$/ }).waitFor(wait)
  })

  await scenario('restarted the running orchestrator', async () => {
    const workspace = new URL(page.url()).searchParams.get('workspace')
    cli('workspace', 'start-orchestrator', workspace, '--harness', 'claude')
    let seat
    await eventually('the orchestrator is listed', () => {
      seat = listed().flatMap(tree => tree.terminals).find(t => t.role === 'orchestrator')
      return seat
    })
    // The orchestrator's row in Agents opens its terminal on the page (ov-1760), whose ⋯ holds Restart Orchestrator.
    await page.locator(`.g-sidebar .g-agent[data-terminal="${seat.id}"]`).click()
    await page.locator('#g-terminal-name').filter({ hasText: /^orchestrator$/i }).waitFor(wait)
    await state('Running')
    await typeAndSee(seat.id, 'before-the-restart', 'before-the-restart')
    const { epoch } = pane(seat.id)
    await shoot(page, 'workday-restart-orchestrator')
    // Restarting a running orchestrator interrupts it, so it is in ⋯ (ov-1751 §5).
    await page.locator('.g-ticket-head').getByRole('button', { name: 'More', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Restart Orchestrator', exact: true }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Restart Orchestrator', exact: true }).click()
    await eventually('a new epoch', () => pane(seat.id).epoch > epoch)
    await state('Running')
    // Keys typed while the terminal is still the replaced process's go nowhere, so they are typed until seen.
    const deadline = Date.now() + wait.timeout
    let screen = ''
    while (!screen.includes('after-the-restart') && Date.now() < deadline) {
      await typeIn('after-the-restart')
      await new Promise(resolve => setTimeout(resolve, 1000))
      screen = cli('terminal', 'screen', seat.id)
    }
    assert(screen.includes('after-the-restart'), `the restarted orchestrator took no keys: ${JSON.stringify(screen.trim().slice(-400))}`)
  })
}

