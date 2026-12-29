#!/usr/bin/env node
// A real runner for the native walks (ov-1964, ov-1981, ov-2043): the
// disposable workday core (crates/daemon/examples/web_workday_runner.rs) with
// its stub orchestrator started, behind `farcooler web`. It keeps everything
// in a scratch folder it deletes when it stops.
//
// runner-walk.mjs and pane-shots.mjs call `startWorkday`. On its own it
// prints the launch address (good for one sign-in) and runs until SIGTERM:
//
//   node scripts/workday.mjs --cli farcooler --workday-runner web_workday_runner
//
// `farcoolerd` sits beside `farcooler`.
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

export async function firstLine(child, what) {
  const lines = createInterface({ input: child.stdout })
  const [line] = await Promise.race([once(lines, 'line'), once(child, 'exit').then(([code]) => { throw new Error(`${what} exited with ${code}`) })])
  lines.close()
  child.stdout.resume()
  return line
}
export const stopper = (child, signal) => async () => {
  if (child.exitCode !== null || child.signalCode) return
  child.kill(signal)
  await once(child, 'exit')
}

/// A short base: the daemon's socket path must fit in sun_path.
export const makeScratch = prefix => mkdtempSync(join(process.env.FARCOOLER_SCRATCH && process.env.FARCOOLER_SCRATCH.length < 60 ? process.env.FARCOOLER_SCRATCH : tmpdir(), prefix))

/// The least `farcooler web --assets` serves: no page is loaded from it here.
function assets(scratch) {
  const dist = join(scratch, 'dist')
  mkdirSync(join(dist, 'a'), { recursive: true })
  const put = (name, bytes) => {
    const [stem, ext] = name.split('.')
    const path = `/a/${stem}.${createHash('sha256').update(bytes).digest('hex').slice(0, 16)}.${ext}`
    writeFileSync(join(dist, path), bytes)
    return path
  }
  const files = Object.fromEntries(['app.js', 'shared-worker.js', 'app.css', 'app.webmanifest'].map(name => [name, put(name, Buffer.from(name.endsWith('webmanifest') ? '{}' : ''))]))
  writeFileSync(join(dist, 'version.json'), JSON.stringify({ files }))
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Far Cooler</title>')
  return dist
}

/// Starts the runner and its web bridge in `scratch`, pushing how to stop each
/// onto `stopping` (run them last first). `farcooler(...)` runs the CLI on it.
/// Without `web` there is no bridge: remote-walk.mjs reaches it over SSH. `hostKeys` is where the core reads its sshd's
/// host keys, one of which a passkey's approval names; without it, this computer's.
export async function startWorkday({ cli, workdayRunner, scratch, stopping, web = true, hostKeys }) {
  if (!existsSync(join(dirname(cli), 'farcoolerd'))) throw new Error(`no farcoolerd beside ${cli}`)
  const core = join(scratch, 'core')
  const runtime = join(core, 'state')
  mkdirSync(join(core, '.ssh'), { recursive: true })
  const runner = spawn(workdayRunner, [core, runtime, join(core, '.ssh', 'authorized_keys')], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...hostKeys && { FARCOOLER_FIXTURE_SSH_HOST_DIR: hostKeys } } })
  stopping.push(stopper(runner, 'SIGINT'))
  if ((await firstLine(runner, 'the workday core')) !== 'ready') throw new Error('the workday core did not become ready')
  const env = { ...process.env, FARCOOLER_HOME: runtime }
  for (const name of Object.keys(env)) if (name.startsWith('FARCOOLER_') && name !== 'FARCOOLER_HOME') delete env[name]
  const farcooler = (...args) => execFileSync(cli, args, { env, encoding: 'utf8' })
  const listed = JSON.parse(farcooler('--json', 'workspace', 'list'))
  const workspace = (Array.isArray(listed) ? listed : listed.workspaces)?.[0]
  if (!workspace) throw new Error(`no workspace: ${JSON.stringify(listed).slice(0, 300)}`)
  // The pane's orchestrator: the runner's stub agent, as services/web's idle walk starts it.
  farcooler('workspace', 'start-orchestrator', workspace.id)
  if (!web) return { workspace, farcooler, core, env }
  const bridge = spawn(cli, ['web', '--no-open', '--assets', assets(scratch)], { env, stdio: ['ignore', 'pipe', 'inherit'] })
  stopping.push(stopper(bridge, 'SIGTERM'))
  return { workspace, farcooler, address: await firstLine(bridge, 'farcooler web') }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const flag = name => { const at = process.argv.indexOf(name); return at > 0 ? resolve(process.argv[at + 1]) : null }
  const [cli, workdayRunner] = [flag('--cli'), flag('--workday-runner')]
  if (!cli || !workdayRunner) { console.error('usage: workday.mjs --cli farcooler --workday-runner BINARY'); process.exit(2) }
  const scratch = makeScratch('fc-wd-')
  const stopping = []
  const stop = async code => {
    for (const stopOne of stopping.reverse()) await stopOne().catch(() => {})
    rmSync(scratch, { recursive: true, force: true })
    process.exit(code)
  }
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => void stop(0))
  try {
    console.log((await startWorkday({ cli, workdayRunner, scratch, stopping })).address)
    setInterval(() => {}, 1 << 30) // until a signal
  } catch (e) {
    console.error(e)
    await stop(1)
  }
}
