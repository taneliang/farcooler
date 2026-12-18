#!/usr/bin/env node
// What an idle page receives from a real runner (ov-1762):
//
//   node test/browser/walk-reconnect.mjs runner --part idle [--wasm DIR] --cli farcooler \
//     --workday-runner web_workday_runner [--seconds 60]
//
// `farcoolerd` sits beside `farcooler`. DIR (or WEB_WASM_DIR) is
// crates/web/build.sh's output, with --module-only or not.
//
// The disposable workday core (crates/daemon/examples/web_workday_runner.rs)
// with an orchestrator started, `farcooler web` in front of it, and headless
// Chrome on idle-harness.tsx: the Board, Needs you and the orchestrator's
// thread over the push transport. With nothing changing, every byte of every
// WebSocket frame the browser receives is counted against budget.json's
// idleBytesPerMinute. Then a ticket is made at the runner, to show the page
// was listening: it arrives, and only the topics its events name are read.
//
// The bridge is loopback, so there is no SSH around the frames. What SSH
// would add to each (about 50 bytes) is reported beside the measured number.

import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { brotliCompressSync, constants } from 'node:zlib'

import { build } from 'esbuild'
import { finish, flag, openChromium } from './journey.mjs'

const path = value => value && resolve(value)
const wasm = path(flag('--wasm') ?? process.env.WEB_WASM_DIR)
const [cli, workdayRunner] = ['--workday-cli', '--workday-runner'].map(name => path(flag(name)))
if (!wasm || !cli || !workdayRunner) throw new Error('--wasm (or WEB_WASM_DIR), --workday-cli and --workday-runner are required')
const seconds = Number(flag('--seconds') ?? 60)
const budget = JSON.parse(readFileSync(new URL('./budget.json', import.meta.url), 'utf8'))
const SSH_PER_FRAME = 50

// A short base: the daemon's socket path must fit in sun_path. A landing check's TMPDIR is its own long scratch
// folder, where the runner refuses the home (ov-1974), so the core then lives under a short /tmp alias, as in
// app-host.mjs.
const scratch = mkdtempSync(join(tmpdir(), 'fc-idle-'))
const alias = join(scratch, 'core/state/farcoolerd.sock').length > 103 ? join('/tmp', `fc-${randomUUID().slice(0, 8)}`) : null
if (alias) symlinkSync(scratch, alias, 'dir')
const base = alias ?? scratch
const stopping = []

/// The page, laid out as `farcooler web --assets` serves a build.
async function assets() {
  const dir = join(scratch, 'dist')
  mkdirSync(join(dir, 'a'), { recursive: true })
  const put = (name, bytes) => {
    const [stem, ext] = name.split('.')
    const path = `/a/${stem}.${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${ext}`
    writeFileSync(join(dir, path), bytes)
    return path
  }
  const module = readFileSync(join(wasm, 'farcooler_web.wasm'))
  const modulePath = put('farcooler_web.wasm', module)
  writeFileSync(join(dir, `${modulePath}.br`), brotliCompressSync(module, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }))
  const bundle = await build({
    entryPoints: ['test/browser/idle-harness.tsx'],
    bundle: true, format: 'esm', target: 'es2022', write: false, jsx: 'automatic', minify: true,
    define: { 'process.env.NODE_ENV': '"production"', __WASM__: JSON.stringify(modulePath) },
    alias: { 'fc-web': join(wasm, 'farcooler_web.js') },
  })
  const files = {
    'app.js': put('app.js', bundle.outputFiles[0].contents),
    'shared-worker.js': put('shared-worker.js', Buffer.from('')),
    'app.css': put('app.css', Buffer.concat([
      readFileSync('src/client/tokens.css'), readFileSync('src/client/glacier/glacier.css'),
      Buffer.from('#board, #thread { height: 400px; display: flex; flex-direction: column; }'),
    ])),
    'app.webmanifest': put('app.webmanifest', Buffer.from('{}')),
  }
  writeFileSync(join(dir, 'version.json'), JSON.stringify({ files }))
  writeFileSync(join(dir, 'index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Idle</title>
<link rel="stylesheet" href="${files['app.css']}"><script type="module" src="${files['app.js']}"></script></head>
<body><div id="root" hidden></div><section id="board" class="board"></section><section id="thread"></section></body></html>`)
  return dir
}

async function firstLine(child, what) {
  const lines = createInterface({ input: child.stdout })
  const [line] = await Promise.race([
    once(lines, 'line'),
    once(child, 'exit').then(([code]) => { throw new Error(`${what} exited with ${code}`) }),
  ])
  lines.close()
  child.stdout.resume()
  return line
}

/// SIGINT, so the core takes its tmux server with it.
const stopper = (child, signal) => async () => {
  if (child.exitCode !== null || child.signalCode) return
  child.kill(signal)
  await once(child, 'exit')
}

const sleep = ms => new Promise(done => setTimeout(done, ms))
const failures = []
const check = (what, ok) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failures.push(what)
}

try {
  const dist = await assets()
  const dir = join(base, 'core')
  const runtime = join(dir, 'state')
  mkdirSync(join(dir, '.ssh'), { recursive: true })
  const core = spawn(workdayRunner, [dir, runtime, join(dir, '.ssh', 'authorized_keys')], { stdio: ['ignore', 'pipe', 'inherit'] })
  stopping.push(stopper(core, 'SIGINT'))
  if ((await firstLine(core, 'the workday core')) !== 'ready') throw new Error('the workday core did not become ready')

  const env = { ...process.env, FARCOOLER_HOME: runtime }
  const farcooler = (...more) => execFileSync(cli, more, { env, encoding: 'utf8' })
  const listed = JSON.parse(farcooler('--json', 'workspace', 'list'))
  const workspace = (Array.isArray(listed) ? listed : listed.workspaces)?.[0]
  if (!workspace) throw new Error(`no workspace: ${JSON.stringify(listed).slice(0, 300)}`)
  farcooler('workspace', 'start-orchestrator', workspace.id)

  const bridge = spawn(cli, ['web', '--no-open', '--assets', dist], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  stopping.push(stopper(bridge, 'SIGTERM'))
  const url = await firstLine(bridge, 'farcooler web')

  const browser = await openChromium()
  stopping.push(() => browser.close())
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  let frames = []
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => frames.push(Buffer.byteLength(payload))))
  await page.goto(url)
  await page.waitForFunction(() => {
    const topics = window.__idle?.state().topics
    return topics && ['board', 'needs', 'thread'].every(kind => topics[kind] === 'live')
  }, null, { timeout: 60_000 })
  const opened = frames.reduce((a, b) => a + b, 0)

  // Let the orchestrator's own start settle: nothing is to be changing.
  await sleep(20_000)
  frames = []
  await page.evaluate(() => { window.__idle.log.reads.length = 0; window.__idle.log.events.length = 0 })
  await sleep(seconds * 1000)
  const bytes = frames.reduce((a, b) => a + b, 0)
  const perMinute = Math.round((bytes * 60) / seconds)
  const overSsh = Math.round(((bytes + frames.length * SSH_PER_FRAME) * 60) / seconds)
  const idle = await page.evaluate(() => ({ ...window.__idle.log, state: window.__idle.state() }))
  console.log(`idle: opening the three topics received ${opened} bytes`)
  console.log(`idle: ${seconds} s: ${frames.length} frames, ${bytes} bytes; events [${idle.events}], reads [${idle.reads}]`)
  check(`idle: bytes received per minute: ${perMinute} (budget ${budget.idleBytesPerMinute})`, perMinute <= budget.idleBytesPerMinute)
  check(`idle: the same with SSH around each frame, estimated: ${overSsh} (budget ${budget.idleBytesPerMinute})`, overSsh <= budget.idleBytesPerMinute)
  check('idle: the three topics are still live', Object.values(idle.state.topics).every(status => status === 'live'))

  // The page was listening all along: a ticket made at the runner arrives.
  farcooler('task', 'create', '--title', 'Heard by the browser', '--workspace', workspace.id)
  await page.waitForFunction(() => window.__idle.state().tickets.includes('Heard by the browser'), null, { timeout: 10_000 })
    .then(() => check('push: a ticket made at the runner reached the Board', true))
    .catch(() => check('push: a ticket made at the runner reached the Board', false))
  await sleep(1000)
  const after = await page.evaluate(() => window.__idle.log)
  console.log(`push: events [${after.events}], reads [${after.reads}]`)
  check('push: it was told by task_changed', after.events.includes('task_changed'))
  check('push: the thread was not read again', !after.reads.includes('thread'))
  check(`no page errors (${errors.slice(0, 3).join('; ')})`, errors.length === 0)
} finally {
  for (const stop of stopping.reverse()) await stop().catch(() => {})
  if (alias) unlinkSync(alias)
  rmSync(scratch, { recursive: true, force: true })
}
finish(failures)
