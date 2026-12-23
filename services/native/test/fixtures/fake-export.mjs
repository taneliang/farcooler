// Stands in for local/publish.mjs in test/sign.test.mjs: writes a small export
// and what it was given. FAKE_* can't reach it (the export's environment is a
// named few), so the commit under export says what to do, in fake.json.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const flag = name => process.argv[process.argv.indexOf(name) + 1]
const app = flag('--app')
const { createdAt = new Date().toISOString(), report } = JSON.parse(readFileSync(join(app, 'fake.json'), 'utf8'))
let terminal = true
try { readFileSync('/dev/tty') } catch { terminal = false }
writeFileSync(report, JSON.stringify({
  env: process.env, argv: process.argv, terminal, bundle: readFileSync(join(app, 'bundle.js'), 'utf8'),
  dirty: execFileSync('git', ['status', '--porcelain'], { cwd: app, encoding: 'utf8' }),
}))
const dir = join(flag('--store'), 'rt1', 'u1')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'index.hbc'), readFileSync(join(app, 'bundle.js')))
writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ fileMetadata: { android: { bundle: 'index.hbc', assets: [] } } }))
writeFileSync(join(dir, 'published.json'), JSON.stringify({ id: 'id-1', createdAt, expoClient: {} }))
