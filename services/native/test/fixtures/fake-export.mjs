// Stands in for local/publish.mjs in test/sign.test.mjs, committed in its
// place: writes a small export and prints what it was given. No variable of
// the test's reaches it, so the commit under export says what to do, in fake.json.
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const flag = name => process.argv[process.argv.indexOf(name) + 1]
const app = flag('--app')
const { createdAt = new Date().toISOString(), trick } = JSON.parse(readFileSync(join(app, 'fake.json'), 'utf8'))
let terminal = true
try { readFileSync('/dev/tty') } catch { terminal = false }
console.log('REPORT', JSON.stringify({
  env: process.env, argv: process.argv, terminal, bundle: readFileSync(join(app, 'bundle.js'), 'utf8'),
  dirty: execFileSync('git', ['status', '--porcelain'], { cwd: app, encoding: 'utf8' }),
}))
const dir = join(flag('--store'), 'rt1', 'u1')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'index.hbc'), readFileSync(join(app, 'bundle.js')))
writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ fileMetadata: { android: { bundle: 'index.hbc', assets: [] } } }))
writeFileSync(join(dir, 'published.json'), JSON.stringify({ id: 'id-1', createdAt, expoClient: {} }))
// What a hostile export could leave for the signer to follow.
const name = bundle => writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ fileMetadata: { android: { bundle, assets: [] } } }))
if (trick === 'link') { symlinkSync('/etc/hostname', join(dir, 'link')); name('link') }
if (trick === 'path') name('../../../checkout/services/native/bundle.js')
if (trick === 'dot') { mkdirSync(join(dir, '.git')); writeFileSync(join(dir, '.git/config'), ''); name('.git/config') }
if (trick === 'extra') { mkdirSync(join(dir, '.git')); writeFileSync(join(dir, '.git/config'), ''); writeFileSync(join(dir, 'manifest-ios.json'), '{}'); chmodSync(join(dir, 'index.hbc'), 0o777) }
if (trick === 'store') { renameSync(flag('--store'), '/work/elsewhere'); symlinkSync('elsewhere', flag('--store')) }
