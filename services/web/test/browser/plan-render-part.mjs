#!/usr/bin/env node
// The real Rust projection's golden and ov-895 edge case fixture, drawn at
// phone and desktop widths. --shots DIR saves narrow UI evidence.
import { join } from 'node:path'
import { build } from 'esbuild'
import { finish, openChromium, shots } from './journey.mjs'
import { harnessHtml, styles } from '../../scripts/styles.mjs'

const out = shots()
const bundle = await build({ entryPoints: ['test/browser/plan-render-harness.ts'], bundle: true, write: false, format: 'esm', target: 'es2022', logLevel: 'error' })
const css = styles().toString()
const html = harnessHtml()
  .replace(/<link rel="stylesheet" href="\{\{app\.css\}\}"[^>]*>/, () => `<style>${css}</style>`)
  .replace(/<script type="module" src="\{\{app\.js\}\}"[^>]*><\/script>/, '')
  // A function, so the bundle's own `$&` and `$'` stay as written.
  .replace('</body>', () => `<script type="module">${bundle.outputFiles[0].text}</script></body>`)
const browser = await openChromium()
const failures = []
try {
  const retryPage = await browser.newPage()
  await retryPage.setContent(html.replace('<head>', '<head><script>window.failWorkflowRead=true</script>'))
  const banner = retryPage.locator('#plan .plan-banner')
  const retry = banner.getByRole('button', { name: 'Try Again', exact: true })
  await retry.waitFor()
  const message = await banner.textContent()
  if (!message.includes('couldn’t read the plan') || /code:|what:|operation-failed|response_too_large/.test(message)) {
    failures.push(`workflow read failure exposes unexpected copy: ${message}`)
  }
  await retry.click()
  await retryPage.locator('#plan .plan-none').waitFor()
  await banner.waitFor({ state: 'detached' })
  await retryPage.close()

  for (const focused of [false, true]) for (const width of [360, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 1100 } })
    await page.setContent(html.replace('<head>', `<head><script>window.focused=${focused}</script>`))
    await page.waitForFunction(() => window.done === true)
    const errors = await page.evaluate(() => {
      const c = window.golden.column
      const root = document.getElementById('plan')
      const out = []
      if (!root.checkVisibility() || root.getBoundingClientRect().width === 0) out.push('plan is hidden')
      for (const row of root.querySelectorAll('[data-agent], [data-task]')) {
        if (!row.checkVisibility() || row.getBoundingClientRect().height === 0) out.push(`hidden row ${row.dataset.agent ?? row.dataset.task}`)
      }
      const text = el => el?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
      const same = (what, actual, expected) => {
        if (JSON.stringify(actual) !== JSON.stringify(expected)) out.push(`${what}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)
      }
      // The Plan leaves out the facts that count what needs the owner; the
      // sidebar's Needs you count says that once (ov-1755).
      const shown = c.facts.filter(f => f.kind !== 'needs_you' && f.kind !== 'stuck')
      same('facts', [...root.querySelectorAll('.plan-fact')].map(text), shown.map(f => f.text))
      if (c.facts.length && !c.facts.some(f => f.kind)) out.push('golden facts carry no kind')
      const stages = [...root.querySelectorAll('.plan-stage')]
      same('stage order', stages.map(s => s.dataset.stage), c.pipeline.map(g => g.stage))
      const cards = [...root.querySelectorAll('[data-agent]')]
      same('unique roster', cards.map(a => a.dataset.agent), c.roster.map(a => a.id))
      if (c.roster.length) same('roster heading', text(root.querySelector('.plan-pipeline h2')), `${c.rosterTitle}${c.agentWords}`)
      if (cards.some(a => a.querySelector('[data-task]'))) out.push('ticket nested under an agent')
      for (const a of c.roster) {
        const card = cards.find(el => el.dataset.agent === a.id)
        for (const words of [a.name, a.title, a.doing, a.time, a.assignmentWords]) {
          if (words && !text(card).includes(words)) out.push(`agent ${a.id}: missing ${words}`)
        }
      }
      for (const g of c.pipeline) {
        const stage = stages.find(s => s.dataset.stage === g.stage)
        if (!stage) { out.push(`missing stage ${g.stage}; found ${stages.map(s => s.dataset.stage)}`); continue }
        if (text(stage.querySelector('h3')) !== `${g.title}${g.countWords}`) out.push(`stage count ${g.stage}`)
        const tickets = [...g.assigned, ...g.unattended]
        same(`${g.stage} membership`, [...stage.querySelectorAll('[data-task]')].map(t => t.dataset.task), tickets.map(t => t.task))
        if (g.count !== tickets.length) out.push(`${g.stage} ticket count differs from membership`)
        for (const t of tickets) {
          const row = [...stage.querySelectorAll('[data-task]')].find(el => el.dataset.task === t.task)
          for (const words of [t.key, t.title, t.detail, t.initiative]) if (words && !text(row).includes(words)) out.push(`ticket ${t.task}: missing ${words}`)
          if (t.detail && !row.getAttribute('aria-label').includes(t.detail)) out.push(`ticket ${t.task}: missing accessible context`)
        }
        if (g.unattendedWords && !text(stage).includes(g.unattendedWords)) out.push(`${g.stage}: missing unassigned count`)
      }
      const rows = [...root.querySelectorAll('.plan-stage [data-task]')].map(t => t.dataset.task)
      if (new Set(rows).size !== rows.length) out.push('duplicate pipeline ticket')
      for (const i of c.initiatives) for (const words of [i.name, i.progress, i.next]) if (words && !text(root).includes(words)) out.push(`initiative ${i.name}: ${words}`)
      same('footer', [...root.querySelectorAll('.plan-count-link')].map(text), c.footer.map(f => f.words))
      if (document.documentElement.scrollWidth > innerWidth) out.push('horizontal overflow')
      return out
    })
    failures.push(...errors.map(e => `${focused ? 'focused' : 'golden'} ${width}: ${e}`))
    if (out && focused) {
      await page.setViewportSize({ width, height: Math.max(1100, await page.evaluate(() => document.getElementById('plan').scrollHeight + 120)) })
      await page.screenshot({ path: join(out, `pipeline-${width}.png`), fullPage: true })
    }
    await page.close()
  }
  const page = await browser.newPage({ viewport: { width: 320, height: 800 } })
  await page.setContent(html)
  await page.waitForFunction(() => window.done === true)
  // What is landing is the Landings page's (ov-1759): a plan that holds only landings reads as one with nothing planned.
  await page.evaluate(() => { document.getElementById('plan').hidden = true })
  failures.push(...await page.evaluate(() => {
    const root = document.getElementById('landing-queue')
    const said = root.textContent
    const out = window.queueGolden.expected.filter(group => said.includes(group.title)).map(group => `the Plan draws the landing ${group.id}`)
    if (!root.querySelector('.plan-none')?.checkVisibility()) out.push('a plan of landings alone does not say nothing is planned')
    return out
  }))
  await page.close()
} finally { await browser.close() }
finish(failures)
