// `npm test` for the web service (ov-1807): the token lint, the plan_view_bin build the needs tests exec
// (`npm run pretest:needs`, which calling vitest directly would otherwise skip), then both vitest runs, the workerd one
// (vitest.config.ts) and the host one (vitest.needs.config.ts), the second whatever the first did.
// It exits non-zero if the lint or either run failed.
//
// It was `npm run lint:tokens && vitest run && npm run test:needs`, which never ran the needs
// tests after a failure in the first run. Under the landing gate (GATE_VITEST_DIR set) each run
// is also written there (scripts/gate-vitest-record.mjs), with its JSON report and run facts, so
// scripts/gate-flaky.py can rerun each failing test alone 3 times, then on the landing base, and
// pass the ones the change did not cause. A lint or build failure stops here, before any run: the
// gate never forgives a failure it was not shown as a failing test.
//
// A landing check narrows the runs to the change (ov-1862): FARCOOLER_WEB_TESTS, set by
// scripts/landing_policy.py, is `{"related": [repo paths], "needs": bool}`. Each run then takes only the test
// files whose imports reach a related path (`vitest related`'s graph), and the host run takes all of its files
// when `needs` is true (Rust that plan_view_bin is built from changed). plan_view_bin is built only when the
// host run has a file to run: that build, not vitest, was most of the step's time. Unset, everything runs, as
// in CI.
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FACTS_REPORTER, gateRecord } from '../../../scripts/gate-vitest-record.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const NEEDS = 'vitest.needs.config.ts'
const RUNS = [[], ['--config', NEEDS]]
const selection = JSON.parse(process.env.FARCOOLER_WEB_TESTS || 'null')

// The test files of one run that the selection reaches, or null for all of them.
async function filesFor(args) {
  const config = args[1] ?? 'vitest.config.ts'
  if (!selection || (config === NEEDS && selection.needs)) return null
  const related = selection.related.map((path) => resolve(ROOT, '../..', path))
  if (!related.length) return []
  const { createVitest } = await import('vitest/node')
  const v = await createVitest('test', { root: ROOT, config: join(ROOT, config), watch: false, related })
  try {
    const specs = await v.getRelevantTestSpecifications()
    return [...new Set(specs.map((s) => relative(ROOT, s.moduleId)))].sort()
  } finally {
    await v.close()
  }
}

function vitest(args, files = []) {
  const bin = fileURLToPath(new URL('../node_modules/.bin/vitest', import.meta.url))
  if (!process.env.GATE_VITEST_DIR) {
    return { code: spawnSync(bin, ['run', ...args, ...files], { stdio: 'inherit', cwd: ROOT }).status ?? 1 }
  }
  const dir = mkdtempSync(join(tmpdir(), 'web-vitest-'))
  const out = join(dir, 'report.json')
  try {
    const r = spawnSync(bin, ['run', ...args, ...files, '--reporter=default', '--reporter=json', `--reporter=${FACTS_REPORTER}`, `--outputFile.json=${out}`], {
      stdio: 'inherit',
      cwd: ROOT,
    })
    const read = (f) => {
      try {
        return JSON.parse(readFileSync(f, 'utf8'))
      } catch {
        return null
      }
    }
    return { code: r.status ?? 1, report: read(out), facts: read(`${out}.facts.json`) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// plan_view_bin, where test/needs-core-setup.ts looks for it. A landing check names a folder for it
// (FARCOOLER_KEPT_PLAN_VIEW, scripts/landing_reach.py, ov-1878), called by a digest of the Rust it is built from: it is
// copied from there, or built and left there. Unset, it is built, as in CI.
function planViewBin() {
  const kept = process.env.FARCOOLER_KEPT_PLAN_VIEW
  const examples = join(resolve(ROOT, process.env.CARGO_TARGET_DIR ?? '../../target'), 'debug/examples')
  const binary = join(examples, 'plan_view_bin')
  if (kept && existsSync(join(kept, 'plan_view_bin'))) {
    mkdirSync(examples, { recursive: true })
    rmSync(binary, { force: true }) // Cargo's is a hard link to its unit: never write through it
    copyFileSync(join(kept, 'plan_view_bin'), binary)
    console.log('web tests: plan_view_bin kept from an earlier check of the same Rust')
    return
  }
  const build = spawnSync('npm', ['run', 'pretest:needs'], { stdio: 'inherit', cwd: ROOT })
  if (build.status !== 0) process.exit(build.status ?? 1)
  if (!kept) return
  try {
    const fresh = mkdtempSync(join(dirname(kept), '.new.'))
    copyFileSync(binary, join(fresh, 'plan_view_bin'))
    renameSync(fresh, kept)
  } catch (error) {
    console.log(`web tests: plan_view_bin was not kept (${error.message})`)
  }
}

const lint = spawnSync('npm', ['run', 'lint:tokens'], { stdio: 'inherit', cwd: ROOT })
if (lint.status !== 0) process.exit(lint.status ?? 1)
const picked = []
for (const args of RUNS) picked.push({ args, files: await filesFor(args) })
if (picked.some(({ args, files }) => args[1] === NEEDS && files?.length !== 0)) {
  planViewBin()
}
let code = 0
for (const { args, files } of picked) {
  const config = args[1] ?? 'vitest.config.ts'
  if (files) console.log(`web tests: ${config}: ${files.length ? `${files.length} related file(s): ${files.join(' ')}` : 'no test file is related to the change'}`)
  if (files?.length === 0) continue
  // A rerun names one file itself (scripts/gate-flaky.py), so the record keeps only the run's own flags.
  const r = vitest(args, files ?? [])
  gateRecord(ROOT, args, r)
  code ||= r.code
}
process.exit(code)
