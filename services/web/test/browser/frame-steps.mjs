// What the browser checks do in Glacier's mounted frame (ov-1742), once, for
// all of them: the old sidebar's workspace select, its Needs You, Plan and
// Board tabs, and its collapse button are gone, and these are their frame
// equivalents.
//
// - A workspace is picked through the palette (the sidebar's switch, or ⌘O): its options
//   are the workspaces' labels, and the picked one's id is `data-workspace`
//   on the frame.
// - Needs you, Board and Plan are the frame's screens: the sidebar's items at
//   desktop widths, the tab bar's on a phone. The Needs you count is the
//   item's own, and the old pages follow the route.
// - Plan and Board are the page slot's: `showPlan` and `showBoard` go there
//   through the route, as a person does.

export const mod = 'Control'

/// Open the workspaces palette: the sidebar's switch where there is a sidebar. A
/// terminal keeps Ctrl+O off a Mac, so on a phone focus leaves it first.
async function chordOpen(page) {
  const switcher = page.locator('.g-switch')
  if (await switcher.isVisible()) return switcher.click()
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.keyboard.press(`${mod}+o`)
}

/// The workspaces the palette offers, in its order.
export async function spaceOptions(page) {
  await chordOpen(page)
  const dialog = page.getByRole('dialog')
  // Empty until the runner's inventory has arrived: a caller that waits for
  // workspaces asks again.
  const listed = await dialog.getByRole('option').first().waitFor({ timeout: 2000 }).then(() => true, () => false)
  const options = listed ? (await dialog.getByRole('option').allInnerTexts()).map(o => o.replace(/✓$/, '').trim()) : []
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  return options
}

/// The palette's workspaces, once `ok` takes them.
export async function waitForOptions(page, ok, timeout = 60_000) {
  const until = Date.now() + timeout
  for (;;) {
    const options = await spaceOptions(page)
    if (ok(options)) return options
    if (Date.now() > until) throw new Error(`the workspace picker offers ${JSON.stringify(options)}`)
    await page.waitForTimeout(500)
  }
}

/// Pick the workspace with this label through the palette.
export async function pickSpace(page, label) {
  // The workspaces arrive with the runner's inventory: ask once the frame names one.
  await page.waitForFunction(() => document.querySelector('.g-shell')?.dataset.workspace)
  // The palette lists the workspace you are in as current, and it can't be picked again.
  const here = await page.locator('.g-switch-name').innerText().catch(() => '')
  if (typeof label === 'string' ? here === label : label.test(here)) return
  await chordOpen(page)
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('option').first().waitFor()
  const option = typeof label === 'string' ? dialog.getByRole('option', { name: label, exact: true }) : dialog.getByRole('option').filter({ hasText: label })
  await option.click({ timeout: 5000 }).catch(async error => {
    throw new Error(`${error.message.split('\n')[0]}; the palette offers ${JSON.stringify(await dialog.getByRole('option').allInnerTexts())}`)
  })
  await dialog.waitFor({ state: 'detached' })
}

/// The picked workspace's id.
export const pickedSpace = page => page.getAttribute('.g-shell', 'data-workspace')

/// The label the frame's sidebar shows for it.
export const pickedLabel = page => page.locator('.g-switch-name').innerText()

/// Wait until the page is at work (connected, past Connect). Not `#work` shown:
/// on the Board, Glacier's list stands in for the old page and the old nodes,
/// `#work` among them, stay mounted but hidden (ov-1756).
export const atWork = (page, options) => page.locator('.page[data-screen="work"]').waitFor(options)

/// Wait for the frame to show the workspace with this id.
export const spaceIs = (page, id, options) =>
  page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace === id, id, options)
export const spaceIsNot = (page, id, options) =>
  page.waitForFunction(id => document.querySelector('.g-shell')?.dataset.workspace !== id, id, options)

/// The frame's link to a screen, in whichever of the sidebar and the tab bar is drawn.
const link = (page, name) => page.locator('.g-sb-group a, .g-tabbar a').filter({ hasText: new RegExp(`^${name}`) }).locator('visible=true').first()

/// Go to a screen through its link, as a person does; a phone's tab bar has no
/// Plan, so there it is G then P (the keyboard map), with focus out of any field.
async function show(page, name, key) {
  const here = link(page, name)
  if (await here.count()) return here.click()
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.keyboard.press('g')
  await page.keyboard.press(key)
}
export const showNeeds = page => show(page, 'Needs you', 'i')
export const showBoard = page => show(page, 'Board', 'b')
export const showPlan = page => show(page, 'Plan', 'p')

/// The Needs you item's count: how many wait, 0 when it draws none.
export async function needsCount(page) {
  const item = link(page, 'Needs you')
  await item.waitFor()
  // The count sits in the item (sidebar, tab bar) or beside it (rail), so look from the item's parent.
  const text = await item.locator('xpath=..').locator('.ui-sidebar-count, .g-tab-count, .g-rail-count').first().innerText({ timeout: 500 }).catch(() => '')
  return Number(text) || 0
}

/// Wait for the Needs you count to be `n`.
export async function waitForNeedsCount(page, n, timeout = 30_000) {
  const until = Date.now() + timeout
  for (;;) {
    const count = await needsCount(page)
    if (count === n) return
    if (Date.now() > until) throw new Error(`Needs you counts ${count}, not ${n}`)
    await page.waitForTimeout(250)
  }
}

/// The Needs you link, for a check of where focus went.
export const needsLink = page => link(page, 'Needs you')

// ov-1778: the old Terminals list, footer and nav row are gone. A terminal is opened from the Agents list (an agent
// with no ticket, or a plain shell; the orchestrator's row opens the pane), and the footer's tools are the palette's.

/// The Agents list's rows that open a terminal on the page, in the sidebar's order.
export const terminalRows = page => page.locator('.g-sidebar .g-agent:not([data-kind="orchestrator"])')

/// Every row's words, the orchestrator's too: its label, not the status glyph's spoken word ("Building").
export const agentTitles = page => page.$$eval('.g-sidebar .g-agent', rows => rows.map(row => (row.querySelector('.ui-sidebar-label') ?? row).textContent.trim()))

/// Open the terminal with these words from the Agents list.
export const openTerminal = (page, name) => terminalRows(page).filter({ hasText: name }).first().click()

/// Open `row`'s terminal and have its screen in front: an agent's page opens on its Activity (ov-1760), and a
/// shell's is its screen alone.
export async function openScreen(page, row) {
  await row.click()
  const tab = page.locator('.g-ticket-page').getByRole('tab', { name: 'Terminal', exact: true })
  const host = page.locator('.g-ticket-page .g-term-host')
  await tab.or(host).first().waitFor({ timeout: 30_000 })
  if (await tab.count()) await tab.click()
}

/// The words of the terminal the page shows, as the Agents list lights it.
export const shownTerminal = page => page.evaluate(() => {
  const row = document.querySelector('.g-sidebar .g-agent[aria-current="page"]')
  return row ? (row.querySelector('.ui-sidebar-label') ?? row).textContent.trim() : null
})

/// Run one of the palette's commands (⌘K) by its words, with focus out of any terminal or field.
export async function runCommand(page, name) {
  // A key pressed before the frame is up is lost, and a loaded machine is slow to draw it (ov-1807).
  await page.locator('.g-shell').waitFor({ state: 'attached' })
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.keyboard.press(`${mod}+k`)
  // The palette's own dialog: the command may open another.
  const dialog = page.getByRole('dialog').filter({ has: page.locator('.ui-palette-input') })
  await dialog.waitFor()
  await page.keyboard.type(name)
  await dialog.getByRole('option', { name: new RegExp(`^${name}`) }).first().click()
  await page.locator('.ui-palette-input').waitFor({ state: 'detached' })
}
