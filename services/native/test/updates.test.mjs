// How old the running update is, and when "This device" warns that checks have
// stopped succeeding (src/updates.ts, N-9, ov-2050).

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { CheckLog, saysUpdates, STALE_DAYS } from '../src/updates.ts'

const DAY = 86_400_000
const START = Date.UTC(2026, 11, 1, 12)
const date = at => new Date(at).toISOString().slice(0, 10)
const quiet = { isUpdateAvailable: false, isUpdatePending: false }

/// A phone's store and clock; `launch` is the app started again on them.
function phone() {
  const held = new Map()
  const p = {
    now: START,
    broken: false,
    held,
    kept: {
      get(key) { if (p.broken) throw new Error('locked'); return held.get(key) ?? null },
      set(key, value) { if (p.broken) throw new Error('locked'); held.set(key, value) },
    },
    launch(seen = quiet) {
      const log = new CheckLog(p.kept, () => p.now)
      log.saw(seen)
      return log
    },
    /// expo-updates' state after a check made now.
    check: (more = {}) => ({ ...quiet, lastCheckForUpdateTimeSinceRestart: new Date(p.now), ...more }),
    warning: log => saysUpdates({ enabled: true, embedded: false, createdAt: new Date(START) }, log.checks, p.now, date).warning,
  }
  return p
}

test('shows the date of what runs, downloaded or built in', () => {
  const says = running => saysUpdates({ enabled: true, embedded: false, createdAt: new Date(START), ...running }, { since: START, checked: START }, START, date)
  assert.equal(says({}).running, 'Running a downloaded update, from 2026-12-01.')
  assert.equal(says({ embedded: true }).running, 'Running the version built into the app, from 2026-12-01.')
  assert.equal(says({ embedded: true, createdAt: null }).running, 'Running the version built into the app.')
  assert.equal(says({}).checked, 'Last successful update check: 2026-12-01.')
  // The phone's own words for a date, with its year.
  assert.match(saysUpdates({ enabled: true, embedded: false, createdAt: new Date(START) }, null, START).running, /2026/)
})

test('warns once no check has succeeded for 14 days, across launches, and stops when one does', () => {
  assert.equal(STALE_DAYS, 14)
  const p = phone()
  p.launch(p.check())
  p.now = START + 14 * DAY - 1
  assert.equal(p.warning(p.launch(p.check({ checkError: new Error('offline') }))), null)
  p.now = START + 14 * DAY
  const log = p.launch(p.check({ checkError: new Error('offline') }))
  assert.match(p.warning(log), /^No update check has succeeded since 2026-12-01, /)
  let told = 0
  const stop = log.onChange(() => told++)
  log.saw(p.check())
  assert.equal(p.warning(log), null)
  assert.equal(told, 1)
  stop()
})

test('counts from the first launch when no check ever succeeded', () => {
  const p = phone()
  p.launch()
  p.now = START + 14 * DAY
  const log = p.launch()
  assert.match(p.warning(log), /since this app was first opened on 2026-12-01/)
  assert.equal(saysUpdates({ enabled: true, embedded: true, createdAt: null }, log.checks, p.now, date).checked, 'No update check has succeeded yet.')
})

test('an update found but not downloaded is no success, and one downloaded is', () => {
  const p = phone()
  const log = p.launch(p.check({ isUpdateAvailable: true }))
  assert.equal(log.checks.checked, null)
  log.saw(p.check({ isUpdateAvailable: true, isUpdatePending: true }))
  assert.equal(log.checks.checked, START)
})

test('a store that can\'t be read is not a first launch, and loses nothing', () => {
  const p = phone()
  p.launch(p.check())
  p.now = START + 20 * DAY
  p.broken = true
  const log = p.launch()
  assert.equal(log.checks, null)
  assert.equal(p.warning(log), null)
  p.broken = false
  log.saw(quiet)
  assert.match(p.warning(log), /since 2026-12-01/)
  // Something unreadable in it is a first launch.
  p.held.set('checks', 'garbage')
  assert.deepEqual(p.launch().checks, { since: p.now, checked: null })
})

test('a clock that ran ahead does not hold the warning off', () => {
  const p = phone()
  p.now = START + 365 * DAY
  p.launch(p.check())
  p.now = START
  p.launch()
  p.now = START + 14 * DAY
  assert.match(p.warning(p.launch()), /since 2026-12-01/)
})

test('a build that takes no updates says so and does not warn', () => {
  const said = saysUpdates({ enabled: false, embedded: false, createdAt: null }, { since: START, checked: null }, START + 100 * DAY, date)
  assert.deepEqual(said, { running: 'Running the version built into the app.', checked: 'This build takes no updates. A new version is a new build.', warning: null })
})

test('both builds\' "This device" show it, and the app watches from its root', () => {
  const read = path => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
  assert.match(read('test-setup/Device.tsx'), /<UpdateStatus \/>/)
  assert.match(read('App.tsx'), /<UpdateWatch \/><CoreProvider>/)
  assert.match(read('App.tsx'), /!testSetup && <Stack\.Screen name="Device" component=\{ThisDevice\}/)
})
