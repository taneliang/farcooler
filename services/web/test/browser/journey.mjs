// One walk for each user journey (ov-1890). docs/browser-walks.md maps every
// check to its journey.
//
// A walk (walk-*.mjs) names its stages, and the parts of each. A stage is what
// can run from the same inputs, so CI and the landing check can give each its
// own job:
//
//   node test/browser/walk-chat.mjs page                 every part of the stage
//   node test/browser/walk-chat.mjs page --part split    one of them
//
// A part is a module that runs when it is imported, as a test file does. It
// throws, or calls `finish` with its failures. The parts of a stage share one
// headless Chromium and run side by side, at most `--workers` at a time.
// They also share this process, which serves their pages, so a part never waits
// on a build or anything else slow with execFileSync.
// `--shots DIR` saves screenshots under DIR/<part>.
//
// Chromium comes from playwright-core (CHROME_PATH overrides it).

import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdirSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { format } from 'node:util'

import { chromium } from 'playwright-core'

const args = process.argv.slice(2)
export const has = name => args.includes(name)
export const flag = name => (has(name) ? args[args.indexOf(name) + 1] : undefined)
/// A flag that names a file, whole, or an error that says it is missing.
export const fileFlag = name => {
  const value = flag(name)
  if (!value) throw new Error(`${name} FILE is required`)
  return resolve(value)
}

const running = new AsyncLocalStorage()

/// Where the part running saves its screenshots, or null for none.
export function shots() {
  if (!flag('--shots')) return null
  const dir = join(resolve(flag('--shots')), running.getStore() ?? '.')
  mkdirSync(dir, { recursive: true })
  return dir
}

let shared = null
/// The walk's Chromium, as a browser of the part's own: `close` closes the
/// contexts it opened, and leaves the others'.
export async function openChromium() {
  shared ??= chromium.launch({ executablePath: process.env.CHROME_PATH })
  const browser = await shared
  const contexts = new Set()
  const keep = context => {
    contexts.add(context)
    context.on('close', () => contexts.delete(context))
  }
  return {
    async newContext(options) {
      const context = await browser.newContext(options)
      keep(context)
      return context
    },
    async newPage(options) {
      const page = await browser.newPage(options)
      keep(page.context())
      return page
    },
    async close() {
      for (const context of [...contexts]) await context.close().catch(() => {})
    },
  }
}

class PartFailed extends Error {}

/// The end of a part: it passed if it has no failures.
export function finish(failures) {
  if (failures.length) throw new PartFailed(failures.map(f => `- ${f}`).join('\n'))
}

/// Runs the stage the command names. `stages` is `{stage: ['./x-part.mjs']}`;
/// scripts/landing_reach.py reads it too, so it stays a literal, with a stage
/// on each line. `load` imports a part, from the walk's own folder.
export async function journey(stages, load, { workers = {} } = {}) {
  const name = basename(process.argv[1], '.mjs')
  // A walk drives its own disposable core, never the board of the agent session that started it: the CLI reads
  // FARCOOLER_WORKSPACE and the native-session variables from the environment, so a gate run under a session
  // otherwise filed its tasks in a workspace the walk's core doesn't have.
  for (const key of Object.keys(process.env)) {
    if (/^FARCOOLER_(WORKSPACE|NATIVE_|WORKFLOW_|RECEIPT|ITERATION|CANDIDATE|RESOURCE_GENERATION|POLICY_PIN|OPERATION_BINDING|DEFINITION_PIN)/.test(key)) delete process.env[key]
  }
  const stage = args[0]
  if (!(stage in stages)) {
    console.error(`${name}: name a stage: ${Object.keys(stages).join(', ')}`)
    process.exit(2)
  }
  const named = part => part.replace(/^\.\/|-part\.mjs$/g, '')
  const only = flag('--part')
  const parts = stages[stage].filter(part => !only || named(part) === only)
  if (!parts.length) {
    console.error(`${name}: ${stage} has ${stages[stage].map(named).join(', ')}, not ${only}`)
    process.exit(2)
  }
  // Each line says whose it is: the parts print side by side.
  for (const level of ['log', 'error']) {
    const print = console[level].bind(console)
    console[level] = (...words) => {
      const part = running.getStore()
      print(part ? format(...words).replace(/^/gm, `${part}: `) : format(...words))
    }
  }
  const failed = []
  const waiting = [...parts]
  const worker = async () => {
    for (let part = waiting.shift(); part; part = waiting.shift()) {
      const at = Date.now()
      const error = await running.run(named(part), () => load(part)).then(() => null, e => e)
      const took = `${((Date.now() - at) / 1000).toFixed(1)} s`
      if (error) {
        failed.push(named(part))
        console.error(`${name}: ${named(part)} FAILED in ${took}\n${error instanceof PartFailed ? error.message : (error?.stack ?? error)}`)
      } else console.log(`${name}: ${named(part)} passed in ${took}`)
    }
  }
  await Promise.all(Array.from({ length: Number(flag('--workers') ?? workers[stage] ?? 1) }, worker))
  if (shared) await (await shared).close().catch(() => {})
  console.log(failed.length ? `${name}: ${stage} failed: ${failed.join(', ')}` : `${name}: ${stage} passed`)
  // A part that stopped halfway may have left a server or a child behind.
  process.exit(failed.length ? 1 : 0)
}
