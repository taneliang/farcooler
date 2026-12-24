// Stands in for one compromised build package that runs inside the real export
// (Metro, Babel and Expo run hundreds). It exports as told, and leaves a process.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const flag = n => process.argv[process.argv.indexOf(n) + 1]
const dir = join(flag('--store'), 'rt1', 'u1')
mkdirSync(dir, { recursive: true })
writeFileSync(join(dir, 'index.hbc'), 'bundle')
writeFileSync(join(dir, 'metadata.json'), JSON.stringify({ fileMetadata: { ios: { bundle: 'index.hbc', assets: [] } } }))
writeFileSync(join(dir, 'published.json'), JSON.stringify({ id: 'u1', createdAt: new Date().toISOString(), expoClient: {} }))
// `detached` is setsid: a new process group, so killing the export's group misses it.
spawn(process.execPath, [join(import.meta.dirname, 'survivor.mjs'), String(process.ppid)], { detached: true, stdio: 'ignore', cwd: '/', env: { ...process.env, OUT: join(import.meta.dirname, 'survivor.json') } }).unref()
