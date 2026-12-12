// A terminal just started, whose read of the runner answers late or never,
// against the person having gone elsewhere by then (ov-1808). In the real app:
// work-check.mjs mounts the work screen without the app's navigation, so it
// can't see which moves the app tells it about.
//
// The reads are held by one edit to the served app bundle: each
// `work_inventory()` call asks `window.gate`, which these steps open and close,
// when its answer may reach the page. Nothing else in the page changes.

import { showBoard, showNeeds, showPlan, terminalRows } from './frame-steps.mjs'

const CALL = '.work_inventory()'
// `take` runs as the read is made, so what is held is what was made while held.
const GATED = '.work_inventory().then(window.gate.take())'

/// Serves the app's script gated, and its page without the script's integrity,
/// which the edit would fail.
async function gate(context, assert) {
  const patched = { calls: 0 }
  await context.route('**/*', async route => {
    const type = route.request().resourceType()
    if (type !== 'script' && type !== 'document') return route.fallback()
    const response = await route.fetch()
    let body = await response.text()
    if (type === 'document') body = body.replace(/\s+integrity="[^"]*"/g, '')
    else {
      patched.calls += body.split(CALL).length - 1
      body = body.replaceAll(CALL, GATED)
    }
    await route.fulfill({ response, body })
  })
  // A page served from here no longer counts as loopback to the browser, which
  // would refuse it the bridge's WebSocket.
  await context.grantPermissions(['local-network-access'])
  await context.addInitScript(() => {
    const gate = { held: null, passed: 0 }
    gate.take = () => {
      const passes = value => (gate.passed++, value)
      if (!gate.held) return passes
      let answer, fail
      const word = new Promise((yes, no) => { answer = yes; fail = () => no(new Error('held read failed')) })
      word.catch(() => {})
      gate.held.push({ answer: () => answer(), fail: () => fail() })
      return value => word.then(() => passes(value))
    }
    window.gate = gate
  })
  return () => assert(patched.calls > 0, `the app's script calls ${CALL}`)
}

export async function lateReadWalk({ context, url, opened, chooseCheckout, assert, wait }) {
  const check = await gate(context, assert)
  const page = await context.newPage()
  await page.goto(url)
  await opened(page)
  check()
  const work = page.getByRole('dialog', { name: 'New Terminal' })
  const selected = () => new URL(page.url()).searchParams.get('terminal')
  const hold = () => page.evaluate(() => { window.gate.held = [] })
  /// Waits for the page's poll to make a read newer than the start's, which
  /// takes its place.
  const overtaken = async () => {
    const made = await page.evaluate(() => window.gate.held.length)
    await page.waitForFunction(n => window.gate.held.length > n, made, wait)
  }
  /// Answers or fails what is held, oldest first, and lets later reads through.
  const settle = how => page.evaluate(how => {
    const reads = window.gate.held
    window.gate.held = null
    for (const read of reads) read[how]()
  }, how)
  /// Waits for the page's poll to read again, so what came before is drawn.
  const polled = async () => {
    const passed = await page.evaluate(() => window.gate.passed)
    await page.waitForFunction(n => window.gate.passed > n, passed, wait)
  }
  /// Starts a shell from a terminal's page with the runner's reads held, and
  /// answers with where the page was.
  async function start() {
    await terminalRows(page).first().click()
    await page.waitForURL(u => u.searchParams.has('terminal'), wait)
    await chooseCheckout(page)
    await work.getByLabel('Terminal Type').selectOption('shell')
    // Read here: the row's click moves the URL a moment after it.
    const from = selected()
    await hold()
    await work.getByRole('button', { name: 'Start Terminal' }).click()
    // The dialog closes as the start's own read is made.
    await work.waitFor({ state: 'hidden', ...wait })
    return from
  }

  // The control: the start's read is overtaken by the poll, and the person
  // stays, so the poll's answer opens the new terminal.
  const from = await start()
  await overtaken()
  await settle('answer')
  await page.waitForURL(u => u.searchParams.has('terminal') && u.searchParams.get('terminal') !== from, wait)

  // A read that fails is the start's last word: a later one moves nothing, even
  // for a person who stayed.
  const stayed = await start()
  await settle('fail')
  await polled()
  await polled()
  assert(selected() === stayed, `a failed read: a later one moved the page to ${page.url()}`)

  for (const [name, show] of [['Board', showBoard], ['Needs you', showNeeds], ['Plan', showPlan]]) {
    const stays = async when => {
      const at = page.url()
      await polled()
      await polled()
      assert(page.url() === at && !selected(), `${when}: the page left ${name} for ${page.url()}`)
    }
    await start()
    await overtaken()
    await show(page)
    await settle('answer')
    await stays('a late read')

    await start()
    await settle('fail')
    await show(page)
    await stays('a failed read')
  }
}
