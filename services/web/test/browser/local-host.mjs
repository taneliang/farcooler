// `farcooler web` on this computer's own core (ov-1471): Chromium on the
// bridge's loopback origin, the real CLI's bridge, no account, relay, passkey
// or SSH. The local-core and restart parts use it. `localWalk` fails a part on
// any request that left this computer, CSP violation or page error.
//
// `farcoolerd` must sit beside the farcooler --workday-cli names (cargo's
// target/debug does). It holds one walk's state, so one part in a process may
// use it.

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { atWork } from './frame-steps.mjs'
import { fileFlag, finish, flag, openChromium, shots as shotsDir } from './journey.mjs'
import { assert, CONNECTED, wait } from './workday-steps.mjs'

export const dist = resolve(flag('--dist') ?? 'dist')
export const cli = fileFlag('--workday-cli')
const workdayRunner = fileFlag('--workday-runner')
if (!existsSync(join(dirname(cli), 'farcoolerd'))) throw new Error(`no farcoolerd beside ${cli}`)
const shots = shotsDir()

// A short base: the daemon's socket path must fit in sun_path.
export const scratch = mkdtempSync(join(tmpdir(), 'fc-lw-'))
export const failures = []
const violations = []
const strays = []
export const stopping = []

export const shoot = async (page, name) => {
  if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
}

/// The disposable workday core, as app-host.mjs starts it, without the
/// sshd in front: its socket is what the bridge splices to.
export async function startWorkdayCore() {
  const dir = join(scratch, 'core')
  const runtime = join(dir, 'state')
  mkdirSync(join(dir, '.ssh'), { recursive: true })
  const tmux = execFileSync('/bin/sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).trim()
  const inventoryUnavailable = join(dir, 'tmux-inventory-unavailable')
  writeFileSync(join(dir, 'tmux'), `#!/bin/sh
if [ "$5" = list-panes ] && [ -f "$WORKDAY_TMUX_INVENTORY_UNAVAILABLE" ]; then
  echo "workday fixture: tmux inventory unavailable" >&2
  exit 1
fi
exec "$WORKDAY_REAL_TMUX" "$@"
`, { mode: 0o700 })
  const core = spawn(workdayRunner, [dir, runtime, join(dir, '.ssh', 'authorized_keys')], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, WORKDAY_REAL_TMUX: tmux, WORKDAY_TMUX_INVENTORY_UNAVAILABLE: inventoryUnavailable },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  // SIGINT: the core kills its own tmux server on the way out.
  stopping.push(async () => {
    if (core.exitCode !== null) return
    core.kill('SIGINT')
    await once(core, 'exit')
  })
  const stdout = createInterface({ input: core.stdout })
  const [line] = await Promise.race([
    once(stdout, 'line'),
    once(core, 'exit').then(([code]) => { throw new Error(`workday core exited with ${code}`) }),
  ])
  stdout.close()
  if (line !== 'ready') throw new Error('workday core did not become ready')
  return { dir, runtime, pid: core.pid, inventoryUnavailable }
}

/// `farcooler web` for the core in `runtime`. Answers its launch address,
/// which is the one line it prints on stdout.
export async function startBridge(runtime, extraEnv = {}) {
  const bridge = spawn(cli, ['web', '--no-open', '--assets', dist], {
    env: { ...process.env, FARCOOLER_HOME: runtime, ...extraEnv },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const stop = async (signal = 'SIGTERM') => {
    if (bridge.exitCode !== null || bridge.signalCode) return
    bridge.kill(signal)
    await once(bridge, 'exit')
  }
  stopping.push(stop)
  const stdout = createInterface({ input: bridge.stdout })
  const [url] = await Promise.race([
    once(stdout, 'line'),
    once(bridge, 'exit').then(([code]) => { throw new Error(`farcooler web exited with ${code}`) }),
  ])
  stdout.close()
  assert(/^http:\/\/127\.0\.0\.1:\d+\/#launch=[0-9a-f]{64}$/.test(url), `the launch address: ${url}`)
  return { url, port: Number(new URL(url).port), pid: bridge.pid, stop }
}

/// Every TCP and UDP socket `pid` listens on or has bound, as its address.
function bound(pid) {
  const lsof = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' })
  const udp = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iUDP'], { encoding: 'utf8' })
  if (lsof.error) {
    // Linux without lsof: ss names the process on each socket it can see.
    const ss = execFileSync('ss', ['-H', '-lntup'], { encoding: 'utf8' })
    return ss.split('\n').filter(l => l.includes(`pid=${pid},`)).map(l => l.trim().split(/\s+/)[4])
  }
  return [lsof.stdout, udp.stdout].flatMap(out => out.split('\n').slice(1).filter(Boolean).map(l => l.trim().split(/\s+/)[8]))
}

export function onlyLoopback(pids, what) {
  for (const pid of pids) {
    const addresses = bound(pid)
    const open = addresses.filter(a => !/^(127\.0\.0\.1|\[::1\]|localhost):/.test(a))
    assert(open.length === 0, `${what} (pid ${pid}) listens beyond loopback: ${open.join(', ')}`)
  }
  console.log(`${what} listen on loopback only`)
}

export const browser = await openChromium()
stopping.push(() => browser.close())

/// A browser profile of its own: no request leaves this computer, and every
/// one that tried is remembered.
export async function newContext() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.hostname === '127.0.0.1') return route.continue()
    strays.push(url.href)
    return route.abort()
  })
  await context.exposeFunction('reportViolation', v => violations.push(v))
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', e =>
      window.reportViolation({ directive: e.effectiveDirective, blocked: e.blockedURI, sample: e.sample }))
  })
  return context
}

export const watch = page => page.on('pageerror', e => failures.push(`page error: ${e.stack ?? e.message}`))

export async function opened(page) {
  await atWork(page, wait)
  await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
}

export async function until(what, ready) {
  const deadline = Date.now() + wait.timeout
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`)
    await new Promise(r => setTimeout(r, 200))
  }
}

export async function step(name, run) {
  try {
    await run()
    console.log(`${name}`)
  } catch (e) {
    failures.push(`${name}: ${e.message.replace(/\s+/g, ' ').slice(0, 800)}`)
    return false
  }
  return true
}

/// Run the part's steps, stop what they started, and end the part.
export async function localWalk(steps) {
  try {
    for (const [name, run] of Object.entries(steps)) await step(name, run)
  } finally {
    for (const stop of stopping.reverse()) await Promise.resolve(stop()).catch(() => {})
  }
  if (strays.length) failures.push(`requests left this computer: ${[...new Set(strays)].join(', ')}`)
  if (violations.length) failures.push(`CSP violations: ${JSON.stringify(violations)}`)
  if (failures.length) failures.push(`scratch kept at ${scratch}`)
  else rmSync(scratch, { recursive: true, force: true })
  finish(failures)
}
