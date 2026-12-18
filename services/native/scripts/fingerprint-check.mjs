#!/usr/bin/env node
// Does this change need a new native build, or is an over-the-air update
// enough? (ov-1945). Compares the app's Expo fingerprint (the hash of
// everything native: the native modules and their versions, the config
// plugins, app.json's native fields, modules/) at HEAD with the one at
// `--base`, for each platform, and says which sources moved.
//
//   node scripts/fingerprint-check.mjs --base <git ref> [--summary FILE]
//
// Exit 0 either way: the answer is the output (and `native=true|false` on
// GITHUB_OUTPUT when set), not a failure. Glacier's own code is JavaScript,
// so a change confined to services/web/src or services/glacier-core never needs a native build.

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

const app = resolve(import.meta.dirname, '..')
const repo = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: app, encoding: 'utf8' }).trim()
const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : undefined }
const base = flag('--base') ?? 'origin/main'
const summary = flag('--summary') ?? process.env.GITHUB_STEP_SUMMARY
const PLATFORMS = ['android', 'ios']

const { createFingerprintAsync, diffFingerprints } = await import(join(app, 'node_modules/@expo/fingerprint/build/index.js'))

async function fingerprints(dir) {
  const out = {}
  for (const platform of PLATFORMS) out[platform] = await createFingerprintAsync(dir, { platforms: [platform], silent: true })
  return out
}

const head = await fingerprints(app)
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? process.env.RUNNER_TEMP ?? tmpdir(), 'fc-fingerprint-'))
let before
try {
  execFileSync('git', ['worktree', 'add', '--detach', scratch, base], { cwd: repo, stdio: 'ignore' })
  const baseApp = join(scratch, relative(repo, app))
  if (!existsSync(join(baseApp, 'package.json'))) {
    before = null
  } else {
    const lockChanged = execFileSync('git', ['diff', '--name-only', base, '--', join(relative(repo, app), 'package-lock.json')], { cwd: repo, encoding: 'utf8' }).trim()
    // The same lock installs the same packages: the base reads HEAD's node_modules.
    if (lockChanged) execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: baseApp, stdio: 'ignore' })
    else symlinkSync(join(app, 'node_modules'), join(baseApp, 'node_modules'))
    before = await fingerprints(baseApp)
  }
} finally {
  execFileSync('git', ['worktree', 'remove', '--force', scratch], { cwd: repo, stdio: 'ignore' })
  rmSync(scratch, { recursive: true, force: true })
}

const lines = [`### Native build needed? (against ${base})`, '']
let native = false
for (const platform of PLATFORMS) {
  if (!before) {
    native = true
    lines.push(`- **${platform}**: yes, the app is new since ${base}`)
    continue
  }
  const same = head[platform].hash === before[platform].hash
  if (!same) native = true
  lines.push(`- **${platform}**: ${same ? 'no, an over-the-air update carries this change' : 'yes, a new native build'} (\`${head[platform].hash.slice(0, 12)}\`)`)
  if (!same) {
    for (const change of diffFingerprints(before[platform], head[platform])) {
      const source = change.addedSource ?? change.removedSource ?? change.afterSource ?? change.source ?? {}
      // A prebuilt android/ or ios/ is listed with no hash (.fingerprintignore
      // empties it): present on one side only, it moves nothing, so say nothing.
      if (source.hash === null) continue
      lines.push(`  - ${change.op}: ${source.type ?? ''} ${source.filePath ?? source.id ?? ''}`.trimEnd())
    }
  }
}
const text = lines.join('\n') + '\n'
process.stdout.write(text)
if (summary) appendFileSync(summary, text)
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `native=${native}\n`)
