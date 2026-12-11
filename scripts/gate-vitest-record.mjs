// What a service's `npm test` hands scripts/gate-flaky.py (ov-1807): one file per vitest run, in the folder
// GATE_VITEST_DIR names, holding the run's exit code, its JSON report and its run facts
// (services/relay/scripts/run-facts-reporter.mjs). The gate decides each failing test's verdict from them:
// rerun alone 3 times, then on the landing base. Outside a gate GATE_VITEST_DIR is unset and nothing is written.
//
//   { cwd, args, code, report, facts }
//
// `cwd` is the service's folder, `args` what followed `vitest run` (a `--config`, or nothing), so the gate's
// rerun is `vitest run <args> <file> -t <name>` there.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The reporter that writes the run facts, beside the JSON report.
export const FACTS_REPORTER = fileURLToPath(new URL('../services/relay/scripts/run-facts-reporter.mjs', import.meta.url))

let n = 0

export function gateRecord(cwd, args, r, dir = process.env.GATE_VITEST_DIR) {
  if (!dir) return
  n += 1
  const name = `${String(Date.now()).padStart(15, '0')}-${process.pid}-${String(n).padStart(3, '0')}.json`
  writeFileSync(join(dir, name), JSON.stringify({ cwd, args, code: r.code, report: r.report ?? null, facts: r.facts ?? null }))
}
