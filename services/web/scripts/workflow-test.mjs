// The review screen's approval journal has a standalone Node test (test/workflow-session.test.mjs). It takes a
// directory of the compiled client modules as its one argument, so vitest, which would run any test/*.test.mjs bare,
// leaves it out (vitest.config.ts) and this runs it: esbuild compiles the module to CommonJS in a scratch directory,
// then the test runs from the repo root, where it reads its fixture.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = path.resolve(web, '../..')
const out = mkdtempSync(path.join(tmpdir(), 'workflow-test-'))
let status = 1
try {
  buildSync({
    entryPoints: [path.join(web, 'src/client/workflow-session.ts')],
    outdir: out,
    format: 'cjs',
    target: 'es2022',
    platform: 'node',
    logLevel: 'error',
  })
  const run = spawnSync(process.execPath, [path.join(web, 'test/workflow-session.test.mjs'), out], { cwd: root, stdio: 'inherit' })
  status = run.status ?? 1
} finally {
  rmSync(out, { recursive: true, force: true })
}
process.exit(status)
