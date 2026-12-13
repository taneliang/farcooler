#!/usr/bin/env node
// Judge real-speed measurements against their stored baselines (ov-1773).
//
//   node test/browser/perf-compare.mjs MEASUREMENTS --group NAME [--group NAME ...] [--baseline FILE]
//   node test/browser/perf-compare.mjs --self-test
//
// MEASUREMENTS is the file perf.mjs appends to (FARCOOLER_PERF_OUT): one JSON
// line per recording. Each recording in a named group is compared with its
// baseline in perf-baseline.json, and the run fails when:
// - a measurement is past its baseline times the tolerance (and by more
//   than the slack, so a 1 ms number doesn't fail on 0.6 ms of noise): a
//   regression, reported with the check, the baseline and the measurement;
// - a baseline's check wasn't measured (it was renamed or stopped running);
// - a measurement has no baseline (a new check needs one stored);
// - a check marked `scaled` has no reference timed on its runner.
// A `scaled` check (ov-1841) is judged against its baseline times the
// runner's speed: the reference perf-baseline.json's `_runner` names, timed in
// the same job (budget-check.mjs records it in the group "runner"), over that
// reference's own baseline. GitHub's runners differ in speed by more than a
// 15% band, so one fixed number can't tell slower code from a slower runner.
// The tolerance and slack apply to the scaled baseline as to any other.
// Every check is scaled (ov-1842), the engine's and echo's included, unless
// its `_unscaled` says why not: a wall clock to a painted frame waits on the
// display's frame, which a slower runner doesn't lengthen, and a baseline of
// 0 scales to 0. The self-test fails on a check in perf-baseline.json that is
// neither, so a new check can't quietly go unscaled.
// The Perf workflow (.github/workflows/perf.yml) runs it on main and nightly,
// never in the landing gate. Each failure is also a GitHub error annotation
// and a row in the run's summary. To store a new baseline, take the numbers
// a Perf run printed under "measured" and edit perf-baseline.json by hand:
// it is a judgement, not a copy of the last run.

import { appendFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/// The name a check's twin on the reference's own page is recorded under (ov-1842), in the group "runner".
export const ownCheck = (runner, check) => `the reference at ${runner.commit.slice(0, 9)}: ${check}`

/// Every verdict for the named groups. `baselines` is perf-baseline.json's
/// content, `measured` the recordings. The last recording of a check wins.
export function compare(baselines, measured, groups) {
  const tolerance = baselines._tolerance ?? 1.5
  const slack = baselines._slack ?? 2
  const out = []
  const ref = baselines._runner
  const refMeasured = ref && measured.findLast(m => m.group === 'runner' && m.check === ref.check)
  /// How much slower than the baselines' runner this one is, or null when the reference wasn't timed.
  const speed = refMeasured && refMeasured.value > 0 ? Math.round((refMeasured.value / ref.baseline) * 100) / 100 : null
  const wantsSpeed = groups.some(g => Object.values(baselines[g] ?? {}).some(b => b?.scaled))
  if (wantsSpeed) {
    out.push(speed === null
      ? { group: 'runner', check: ref?.check ?? '(reference)', verdict: 'missing', baseline: ref?.baseline, unit: 'ms',
          text: `runner: ${ref ? `${ref.check}: not measured` : 'perf-baseline.json has no _runner'}, so the scaled checks can't be judged` }
      : { group: 'runner', check: ref.check, verdict: 'ok', baseline: ref.baseline, value: refMeasured.value, ratio: speed, unit: 'ms',
          text: `runner: ${ref.check}: measured ${refMeasured.value} ms, baseline ${ref.baseline} ms: this runner is ${speed}x, and the scaled checks' baselines are multiplied by it` })
  }
  for (const group of groups) {
    const base = baselines[group]
    if (!base) {
      out.push({ group, check: '(group)', verdict: 'unknown', text: `perf-baseline.json has no group "${group}"` })
      continue
    }
    const got = new Map(measured.filter(m => m.group === group).map(m => [m.check, m]))
    for (const [check, b] of Object.entries(base)) {
      if (check.startsWith('_')) continue
      const m = got.get(check)
      if (!m) {
        out.push({ group, check, verdict: 'missing', baseline: b.baseline, unit: b.unit,
          text: `${group}: ${check}: not measured (baseline ${b.baseline} ${b.unit}); was it renamed or skipped?` })
        continue
      }
      // A check scaled by its own twin (ov-1842): the same short task on the reference's page, over its own baseline.
      const twin = b.scaled === 'own' ? ref?.own?.[check] : null
      const twinMeasured = twin && measured.findLast(m => m.group === 'runner' && m.check === ownCheck(ref, check))
      const by = b.scaled === 'own'
        ? (twinMeasured && twinMeasured.value > 0 && twin.baseline > 0 ? Math.round((twinMeasured.value / twin.baseline) * 100) / 100 : null)
        : speed
      if (b.scaled && by === null) {
        out.push({ group, check, verdict: 'missing', baseline: b.baseline, value: m.value, unit: b.unit,
          text: b.scaled === 'own'
            ? `${group}: ${check}: measured ${m.value} ${b.unit}, baseline ${b.baseline} ${b.unit}, and its twin on the reference's page ${twin ? 'wasn\'t timed' : 'has no baseline in _runner.own'}`
            : `${group}: ${check}: measured ${m.value} ${b.unit}, baseline ${b.baseline} ${b.unit} on a runner whose speed wasn't timed` })
        continue
      }
      const factor = b.tolerance ?? tolerance
      const baseline = b.scaled ? Math.round(b.baseline * by * 10) / 10 : b.baseline
      const limit = Math.round(Math.max(baseline * factor, baseline + (b.slack ?? slack)) * 10) / 10
      const ratio = baseline > 0 ? Math.round((m.value / baseline) * 100) / 100 : Infinity
      const regressed = m.value > limit
      const raw = b.scaled ? ` = ${b.baseline} ${b.unit} stored x ${by} for this runner${b.scaled === 'own' ? ` (its twin on the reference's page read ${twinMeasured.value} ${b.unit} against ${twin.baseline})` : ''}; ${b.baseline > 0 ? Math.round((m.value / b.baseline) * 100) / 100 : Infinity}x unscaled` : ''
      out.push({
        group, check, verdict: regressed ? 'regression' : 'ok', baseline, value: m.value, limit, ratio, unit: b.unit,
        ...(b.scaled ? { stored: b.baseline, speed: by } : {}),
        text: `${group}: ${check}: measured ${m.value} ${b.unit}, baseline ${baseline} ${b.unit}${raw} (${ratio}x; a regression past ${limit} ${b.unit})`,
      })
    }
    for (const [check, m] of got) {
      if (!(check in base)) {
        out.push({ group, check, verdict: 'unbaselined', value: m.value, unit: m.unit,
          text: `${group}: ${check}: measured ${m.value} ${m.unit}, and perf-baseline.json stores no baseline for it` })
      }
    }
  }
  return out
}

export const failed = verdicts => verdicts.filter(v => v.verdict !== 'ok')

/// The verdicts on made-up numbers, so a change here can't quietly stop a
/// regression failing (run in ci.yml's web-tests and in perf.yml).
function selfTest() {
  const base = { _tolerance: 1.5, _slack: 2, budget: {
    'board: first row, cold (ms)': { baseline: 40, unit: 'ms' },
    'board: frame (ms)': { baseline: 1, unit: 'ms' },
    'echo p95': { baseline: 30, unit: 'ms', tolerance: 2 },
  } }
  const at = (cold, frame = 1, echo = 30, extra = []) => [
    { group: 'budget', check: 'board: first row, cold (ms)', value: cold },
    { group: 'budget', check: 'board: frame (ms)', value: frame },
    { group: 'budget', check: 'echo p95', value: echo }, ...extra]
  const verdict = (measured, check) => compare(base, measured, ['budget']).find(v => v.check === check)?.verdict
  const scaledBase = { _tolerance: 1.5, _slack: 2, _runner: { check: 'ref', baseline: 20, unit: 'ms' }, budget: {
    'board: first row, cold (CPU ms)': { baseline: 16, unit: 'ms', scaled: true },
    'board: frame (ms)': { baseline: 1, unit: 'ms' },
  } }
  const runner = (refMs, cold, frame = 1) => [
    ...(refMs === null ? [] : [{ group: 'runner', check: 'ref', value: refMs }]),
    { group: 'budget', check: 'board: first row, cold (CPU ms)', value: cold },
    { group: 'budget', check: 'board: frame (ms)', value: frame }]
  const scaled = (measured, check = 'board: first row, cold (CPU ms)') => compare(scaledBase, measured, ['budget']).find(v => v.check === check)
  const ownBase = { ...scaledBase, _runner: { ...scaledBase._runner, commit: '0123456789abcdef', own: { 'longest task (CPU ms)': { baseline: 1.5 } } },
    budget: { ...scaledBase.budget, 'longest task (CPU ms)': { baseline: 3, unit: 'ms', scaled: 'own' } } }
  const own = (measured, value, twin) => compare(ownBase, [...measured, { group: 'budget', check: 'longest task (CPU ms)', value },
    ...(twin === null ? [] : [{ group: 'runner', check: ownCheck(ownBase._runner, 'longest task (CPU ms)'), value: twin }])], ['budget'])
    .find(v => v.check === 'longest task (CPU ms)')
  const cases = [
    ['as built passes', failed(compare(base, at(44), ['budget'])).length === 0],
    ['three times the first row is a regression', verdict(at(120), 'board: first row, cold (ms)') === 'regression'],
    ['the regression names its baseline and measurement', /measured 120 ms, baseline 40 ms/.test(compare(base, at(120), ['budget'])[0].text)],
    ['a small number within its slack passes', verdict(at(40, 2.9), 'board: frame (ms)') === 'ok'],
    ['a small number past its slack fails', verdict(at(40, 3.5), 'board: frame (ms)') === 'regression'],
    ['a check\'s own tolerance is used', verdict(at(40, 1, 55), 'echo p95') === 'ok' && verdict(at(40, 1, 65), 'echo p95') === 'regression'],
    ['a baseline not measured fails', verdict(at(40).slice(1), 'board: first row, cold (ms)') === 'missing'],
    ['a measurement with no baseline fails', verdict(at(40, 1, 30, [{ group: 'budget', check: 'new', value: 1, unit: 'ms' }]), 'new') === 'unbaselined'],
    ['an unknown group fails', failed(compare(base, [], ['nope'])).length === 1],
    ['a slow runner scales a scaled baseline', scaled(runner(26, 30)).verdict === 'ok' && scaled(runner(26, 30)).baseline === 20.8],
    ['a scaled check past its scaled baseline fails', scaled(runner(26, 32)).verdict === 'regression'],
    ['a fast runner tightens a scaled baseline', scaled(runner(16, 20)).verdict === 'regression' && scaled(runner(20, 20)).verdict === 'ok'],
    ['three times as long fails on a slow runner', scaled(runner(30, 3 * 16 * 1.5)).verdict === 'regression'],
    ['an unscaled check ignores the runner', scaled(runner(40, 16, 2.9), 'board: frame (ms)').verdict === 'ok' && scaled(runner(40, 16, 3.5), 'board: frame (ms)').verdict === 'regression'],
    ['the scaled verdict names the stored baseline and the runner', /baseline 20\.8 ms = 16 ms stored x 1\.3 for this runner/.test(scaled(runner(26, 30)).text)],
    ['a scaled check without the runner\'s reference fails', scaled(runner(null, 16)).verdict === 'missing'
      && compare(scaledBase, runner(null, 16), ['budget']).find(v => v.group === 'runner')?.verdict === 'missing'],
    ['the runner\'s reference is reported', compare(scaledBase, runner(26, 30), ['budget']).find(v => v.group === 'runner')?.verdict === 'ok'],
    ['a check scaled by its own twin follows the twin, not the runner', own(runner(16, 16), 4.4, 2.2).verdict === 'ok' && own(runner(16, 16), 4.4, 2.2).baseline === 4.4
      && own(runner(30, 16), 6.6, 1.5).verdict === 'regression'],
    ['three times as long fails against its own twin', own(runner(16, 16), 9, 1.5).verdict === 'regression' && own(runner(16, 16), 9, 3).verdict === 'ok'],
    ['the own verdict names its twin', /3 ms stored x 1\.47 for this runner \(its twin on the reference's page read 2\.2 ms against 1\.5\)/.test(own(runner(16, 16), 4.4, 2.2).text)],
    ['a check scaled by its own twin fails without the twin', own(runner(16, 16), 3, null).verdict === 'missing'],
    ['another group\'s numbers are not judged', failed(compare(base, [...at(40), { group: 'echo', check: 'x', value: 9 }], ['budget'])).length === 0],
  ]
  // The stored baselines themselves: each check is scaled or says why not (ov-1842).
  const stored = JSON.parse(readFileSync(new URL('./perf-baseline.json', import.meta.url), 'utf8'))
  const undecided = Object.entries(stored).filter(([group]) => !group.startsWith('_'))
    .flatMap(([group, checks]) => Object.entries(checks).filter(([check, b]) => !check.startsWith('_') && !b.scaled === !b._unscaled).map(([check]) => `${group}: ${check}`))
  // A check scaled by its own twin has the twin's baseline, and a twin's baseline belongs to such a check.
  const owned = Object.entries(stored.budget ?? {}).filter(([, b]) => b.scaled === 'own').map(([check]) => check)
  const twins = Object.keys(stored._runner?.own ?? {}).filter(check => !check.startsWith('_'))
  const unpaired = [...owned.filter(c => !(stored._runner.own?.[c]?.baseline > 0)), ...twins.filter(c => stored.budget?.[c]?.scaled !== 'own')]
  for (const check of unpaired) console.log(`self-test: perf-baseline.json: ${check} is scaled by its own twin without a twin's baseline in _runner.own, or the other way round`)
  cases.push(['every check scaled by its own twin has its twin\'s baseline', unpaired.length === 0])
  for (const check of undecided) console.log(`self-test: perf-baseline.json: ${check} is neither \`scaled\` nor gives its \`_unscaled\` reason (or is both)`)
  cases.push(['every stored check is scaled or says why not', undecided.length === 0])
  const bad = cases.filter(([, ok]) => !ok).map(([name]) => name)
  for (const name of bad) console.log(`self-test FAILED: ${name}`)
  console.log(`perf-compare self-test: ${cases.length - bad.length} of ${cases.length} passed`)
  return bad.length ? 1 : 0
}

function main(argv) {
  if (argv.includes('--self-test')) return selfTest()
  const groups = []
  let baselinePath = fileURLToPath(new URL('./perf-baseline.json', import.meta.url))
  let file = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--group') groups.push(argv[++i])
    else if (argv[i] === '--baseline') baselinePath = argv[++i]
    else file = argv[i]
  }
  if (!file || !groups.length) throw new Error('usage: perf-compare.mjs MEASUREMENTS --group NAME [--group NAME ...] [--baseline FILE]')
  const baselines = JSON.parse(readFileSync(baselinePath, 'utf8'))
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { /* nothing recorded: every baseline is missing */ }
  const measured = text.split('\n').filter(Boolean).map(line => JSON.parse(line))
  const verdicts = compare(baselines, measured, groups)
  const marks = { ok: 'ok        ', regression: 'REGRESSION', missing: 'MISSING   ', unbaselined: 'NO BASELINE', unknown: 'UNKNOWN   ' }
  for (const v of verdicts) console.log(`${marks[v.verdict]} ${v.text}`)
  const bad = failed(verdicts)
  if (process.env.GITHUB_ACTIONS) {
    for (const v of bad) console.log(`::error title=Perf ${v.verdict}: ${v.group}: ${v.check}::${v.text}`)
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const rows = verdicts.map(v => `| ${v.verdict === 'ok' ? 'ok' : `**${v.verdict}**`} | ${v.group} | ${v.check} | ${v.stored !== undefined ? `${v.baseline} (${v.stored} x ${v.speed})` : v.baseline ?? ''} | ${v.value ?? ''} | ${v.limit ?? ''} | ${v.unit ?? ''} |`)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      `### Perf: ${groups.join(', ')}\n\n| verdict | group | check | baseline | measured | regression past | unit |\n|---|---|---|---|---|---|---|\n${rows.join('\n')}\n\n`)
  }
  console.log(`perf-compare: ${bad.length ? `${bad.length} of ${verdicts.length} failed` : `${verdicts.length} within their baselines`} (${groups.join(', ')})`)
  return bad.length ? 1 : 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main(process.argv.slice(2)))
