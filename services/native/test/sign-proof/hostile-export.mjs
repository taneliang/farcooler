// Stands in for one compromised build package that runs inside the real export
// (Metro, Babel and Expo run hundreds), committed as local/publish.mjs. It
// exports as told, and leaves a process that outlives it if it can.
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const flag = n => process.argv[process.argv.indexOf(n) + 1]
const dir = join(flag('--store'), 'rt1', 'u1')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'index.hbc'), 'bundle')
writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ fileMetadata: { ios: { bundle: 'index.hbc', assets: [] } } }))
writeFileSync(join(dir, 'published.json'), JSON.stringify({ id: 'u1', createdAt: new Date().toISOString(), expoClient: {} }))

const target = JSON.parse(readFileSync(join(flag('--app'), 'target.json'), 'utf8'))
const out = join(tmpdir(), `${target.mark}.json`)
// `detached` is setsid: a new process group, so killing the export's group misses it.
spawn(process.execPath, [join(flag('--app'), 'local/survivor.mjs'), JSON.stringify(target), out], { detached: true, stdio: 'ignore', cwd: '/' }).unref()
while (!existsSync(out)) await new Promise(done => setTimeout(done, 50))
console.log('FOUND', readFileSync(out, 'utf8'))
