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
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FACTS_REPORTER, gateRecord } from '../../../scripts/gate-vitest-record.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const RUNS = [[], ['--config', 'vitest.needs.config.ts']]

function vitest(args) {
  const bin = fileURLToPath(new URL('../node_modules/.bin/vitest', import.meta.url))
  if (!process.env.GATE_VITEST_DIR) {
    return { code: spawnSync(bin, ['run', ...args], { stdio: 'inherit', cwd: ROOT }).status ?? 1 }
  }
  const dir = mkdtempSync(join(tmpdir(), 'web-vitest-'))
  const out = join(dir, 'report.json')
  try {
    const r = spawnSync(bin, ['run', ...args, '--reporter=default', '--reporter=json', `--reporter=${FACTS_REPORTER}`, `--outputFile.json=${out}`], {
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

const lint = spawnSync('npm', ['run', 'lint:tokens'], { stdio: 'inherit', cwd: ROOT })
if (lint.status !== 0) process.exit(lint.status ?? 1)
const build = spawnSync('npm', ['run', 'pretest:needs'], { stdio: 'inherit', cwd: ROOT })
if (build.status !== 0) process.exit(build.status ?? 1)
let code = 0
for (const args of RUNS) {
  const r = vitest(args)
  gateRecord(ROOT, args, r)
  code ||= r.code
}
process.exit(code)
