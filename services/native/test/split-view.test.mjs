// The trial of the system's split view (ov-2274), with no Mac: it is in no build but its own, its native part is found by
// Expo once scripts/split.sh has put it there, and the Mac's walk tells what it saw from what it couldn't, on stand-ins.
// What UIKit does is native.yml's `split_view` run to show, and scripts/split-walk.mjs has the trial's JavaScript.

import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { promisify } from 'node:util'

import { splitTable, splitView } from '../scripts/split-mac.mjs'

const app = resolve(import.meta.dirname, '..')
const require = createRequire(import.meta.url)
const exec = promisify(execFile)
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-split-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

// The walk's stand-in tables are no result, so neither CI's summary nor the log of this test has them.
delete process.env.GITHUB_STEP_SUMMARY

const has = async dir => {
  const { stdout } = await exec('npx', ['expo-modules-autolinking', 'resolve', '--platform', 'apple', '--json'], { cwd: dir, maxBuffer: 1 << 26 })
  return JSON.parse(stdout).modules.find(module => module.packageName === 'fc-split')
}

test('only a checkout that split.sh prepared has the trial\'s native part, and the app\'s fingerprint has none of it', async () => {
  const dir = join(scratch, 'app')
  mkdirSync(join(dir, 'test/split'), { recursive: true })
  for (const path of ['package.json', 'scripts/split.sh', 'modules', 'test/split/module']) cpSync(join(app, path), join(dir, path), { recursive: true })
  symlinkSync(join(app, 'node_modules'), join(dir, 'node_modules'))
  assert.equal(await has(dir), undefined)
  await exec('bash', [join(dir, 'scripts/split.sh'), 'prepare'], { cwd: dir })
  const found = await has(dir)
  assert.deepEqual(found.pods.map(pod => pod.podName), ['FcSplit'])
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).expo.autolinking.ios.buildFromSource, ['RNScreens'])

  assert.equal(existsSync(join(app, 'modules/fc-split')), false, 'the trial\'s native part is in the app')
  const { sources } = await require('@expo/fingerprint').createFingerprintAsync(app, { platforms: ['ios'], silent: true })
  assert.deepEqual(sources.map(source => source.filePath ?? '').filter(file => file.includes('split')), [])
})

const column = (x, width, shows = true, made = 1) => ({ x, width, height: 900, made, shows })
const said = { width: 2494, height: 1299, place: 'board', open: true, chat: true, native: { window: true, collapsed: false, display: 5, behavior: 1, bars: [{}, {}] },
  columns: { sidebar: column(0, 286), list: column(286, 416), open: column(702, 1298), chat: column(2000, 494, false, 2) } }

test('a step says each column\'s width, which are on show, and what was made again', () => {
  assert.equal(splitTable([{ step: 'a | b', said }]).split('\n')[2],
    '| a \\| b | 2494 × 1299 | sidebar 286, list 416, item 1298, (chat 494) | columns, display 5, behavior 1 | 2 | board, item open, chat | none | chat 2 times |')
  assert.match(splitTable([{ step: 'none', said: {} }]), /sidebar \?.*not asked/)
  assert.match(splitTable([{ step: 'half open', said: { ...said, fold: { x: 465.6, y: 0, width: 20, height: 669, active: true } } }]), /chat 494\); fold 466,0 20 × 669 \|/)
})

test('the Mac\'s walk drags at a column\'s edge, goes on past a step that fails, and fails with no columns', async t => {
  t.mock.method(console, 'log', () => {})
  const run = async (name, { notes, broken }) => {
    const out = join(scratch, name), wrong = [], asked = [], shots = []
    mkdirSync(out)
    await splitView({
      out, sleep: async () => {}, until: async (_, look) => look(), fail: text => wrong.push(text), call: (_, args) => shots.push(args.at(-1)),
      launch: async () => ({ pid: 7, start: { ok: true }, notes: async () => notes }),
      ask: (...args) => { asked.push(args); if (args.includes(broken)) throw new Error(`nothing on show is ${broken}`); return [{ id: 3 }] },
    })
    return { out, wrong, asked, shots }
  }
  const good = await run('good', { notes: [{ what: 'split', said }] })
  assert.deepEqual(good.wrong, [])
  assert.deepEqual(good.asked.filter(([what]) => what === 'drag').slice(0, 2), [['drag', 7, 220, 400, 280], ['drag', 7, 541, 400, 621]])
  assert.equal(new Set(good.shots).size, good.shots.length)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(good.out, 'split.json'), 'utf8'))), ['both', 'one'])

  const part = await run('part', { notes: [{ what: 'split', said }], broken: 'split-go-needs' })
  assert.deepEqual(part.wrong, ['both', 'one'].map(bars => `split ${bars}, a list from the sidebar: nothing on show is split-go-needs`))
  assert.equal(part.shots.length, good.shots.length - 2)

  const none = await run('none', { notes: [] })
  assert.equal(none.wrong.length, 2)
  assert.match(none.wrong[0], /the columns never drew/)
  assert.deepEqual(readdirSync(none.out).sort(), ['split.json', 'split.md'])
})
