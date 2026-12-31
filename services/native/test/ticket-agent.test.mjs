// A ticket opened from Needs you shows its agent and terminal, whatever workspace
// the app is on (ov-2114). It said no agent was working on it, and offered to start
// one, because the page read only the app's own workspace's agents. No device here:
// the app's own screens run in Chrome over a runner with two workspaces
// (ticket-agent/page.tsx).

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { expoExport } from '../scripts/one-export.mjs'
import { CHROME, openPage } from './chrome-page.mjs'

const chrome = (() => { try { execFileSync(CHROME, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })()
test('a ticket in another workspace shows its agent, and offers to start one only once it knows there is none', { skip: !chrome && !process.env.CI && `no ${CHROME}` }, async t => {
  const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-ticket-agent-'))
  after(() => rmSync(scratch, { recursive: true, force: true }))
  const built = join(scratch, 'export')
  await expoExport(['export:embed', '--platform', 'web', '--entry-file', 'test/ticket-agent/page.tsx', '--dev', 'false'], built, { share: true })
  const page = join(built, 'page.html')
  writeFileSync(page, '<!doctype html><title>ticket</title><body><script src="page.js"></script>')
  const { runs, why } = await openPage(page, { until: heard => heard.find(({ type }) => type === 'ran' || type === 'failed'), seconds: 120 })
  assert.ok(runs, why)
  t.diagnostic(JSON.stringify(runs))
  const has = (run, wanted) => assert.deepEqual(Object.fromEntries(Object.keys(wanted).map(key => [key, runs[run][key]])), wanted, `${run}: ${JSON.stringify(runs[run])}`)

  has('unread', { unread: true, none: false, start: null, attached: [] })
  has('read', { unread: false, none: false, start: null, attached: ['term-s'], doing: true, bar: true })
  has('first', { unread: false, none: false, start: null, attached: ['term-m'], doing: true, bar: true })
  // The ticket is in one workspace and its agent's terminal in the other: whichever the app is on.
  has('far', { unread: false, none: false, start: null, attached: ['term-far'], doing: true, bar: true })
  has('left', { unread: false, none: false, start: null, attached: ['term-left'], doing: true, bar: true })

  // A message the runner refused says why in the ticket's own words, which name its agent (ov-2236).
  has('toAgent', { agent: true, files: false, orchestrator: false })
  has('toNotes', { agent: false, files: true, orchestrator: false })

  // The runner's moves in a row are one line, which opens to each (ov-2270).
  assert.deepEqual(runs.moves, { folded: { line: true, each: false }, open: 'true' })

  has('offered', { unread: false, none: true, start: 'on', unsent: false })
  has('unsent', { unsent: true, start: 'on', agent: 'Agent, Codex' })
  has('refused', { unsent: false, start: 'on' })
  assert.deepEqual(runs.refused.asked, { action: 'startAgent', ticket: 'sd-2', agent: 'codex' })
  has('again', { unread: true, none: false, start: null })
  has('back', { unread: false, none: true, start: 'on', agent: 'Agent, Codex' })
  has('off', { none: true, start: 'off' })
  has('started', { none: false, start: null, attached: ['term-new'], doing: true })
})
