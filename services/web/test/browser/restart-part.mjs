// A daemon restart with replay (ov-1471), on a real `farcoolerd` that
// `farcooler web` started: the daemon is stopped under an attached shell, the
// bridge starts it again when the page reconnects, the reattached pane replays
// what tmux kept, and typing reaches the same shell.
//
//   node test/browser/walk-reconnect.mjs runner --part restart --workday-runner BINARY --workday-cli farcooler

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { cli, localWalk, newContext, onlyLoopback, opened, scratch, shoot, startBridge, stopping, until, watch } from './local-host.mjs'
import { assert, CONNECTED, LIVE, wait } from './workday-steps.mjs'

/// A real core the bridge starts, stopped under an attached shell.
async function daemonRestart() {
  const home = join(scratch, 'home')
  const repo = join(scratch, 'repos', 'restart')
  mkdirSync(repo, { recursive: true })
  const git = (...a) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.email=t@localhost', '-c', 'user.name=Restart', 'commit', '-qm', 'Base', '--allow-empty')
  // Stand-in agents and a plain shell for every pane this core starts.
  const env = { FARCOOLER_TEST_STUB_AGENTS: '1', FARCOOLER_TEST_SHELL: '/bin/sh' }
  const bridge = await startBridge(home, env)
  const daemonEnv = { ...process.env, FARCOOLER_HOME: home, ...env }
  const run = (...a) => execFileSync(cli, a, { env: daemonEnv, encoding: 'utf8' })
  // The bridge started this core, and its terminals outlive it in tmux by
  // design: both are stopped here, the tmux server by the name the core gave
  // it (crates/tmux's `farcooler-<install id>`).
  stopping.push(() => {
    spawnSync(cli, ['daemon', 'stop'], { env: { ...process.env, FARCOOLER_HOME: home }, stdio: 'ignore' })
    const id = join(home, 'install-id')
    if (existsSync(id)) spawnSync('tmux', ['-L', `farcooler-${readFileSync(id, 'utf8').trim()}`, 'kill-server'], { stdio: 'ignore' })
  })
  run('root', 'add', join(scratch, 'repos'))
  run('repo', 'register', repo)
  const repoId = JSON.parse(run('--json', 'repo', 'list')).repositories[0].id
  const tree = JSON.parse(run('--json', 'worktree', 'create', '--branch', 'restart', repoId, 'Restart checkout'))
  const shell = JSON.parse(run('--json', 'terminal', 'create', tree.id, '--title', 'Restart shell')).id
  assert(shell, 'a shell to restart under')

  const context = await newContext()
  const page = await context.newPage()
  watch(page)
  /// Every byte the page's channels received since `from`, as text.
  const received = []
  page.on('websocket', ws => ws.on('framereceived', f => received.push(Buffer.from(f.payload).toString('latin1'))))
  await page.goto(bridge.url.replace('/#', `/?terminal=${shell}#`))
  await opened(page)
  await page.waitForSelector(LIVE, wait)
  const screen = () => run('terminal', 'screen', shell)
  await page.locator(LIVE).click()
  await page.keyboard.type("printf 'before-%d\\n' 7")
  await page.keyboard.press('Enter')
  await until('the shell printed before-7', () => screen().includes('before-7'))
  onlyLoopback([bridge.pid], 'the bridge')

  // The page reconnects by itself (ov-1653), and the bridge starts the core
  // again for it, often before `daemon stop` (which blocks this process)
  // returns: every word the runner line shows is kept, so a Reconnecting
  // that has passed is still seen, and a Reconnect request fails the walk.
  await page.evaluate(() => {
    const health = document.getElementById('runner-health')
    globalThis.__healthSeen = []
    new MutationObserver(() => globalThis.__healthSeen.push(health.textContent)).observe(health, { childList: true, characterData: true, subtree: true })
  })
  const from = received.length
  run('daemon', 'stop')
  await page.waitForFunction(() => globalThis.__healthSeen.some(word => !/^Connected/.test(word)), null, wait)
  await page.locator('#runner-health').filter({ hasText: CONNECTED }).waitFor({ ...wait, state: 'attached' })
  const seen = await page.evaluate(() => globalThis.__healthSeen)
  assert(!seen.includes('Disconnected') && !seen.includes('Unavailable'), `the page asked for Reconnect after the core restarted: ${seen.join(' → ')}`)
  await page.waitForSelector(LIVE, wait)
  await until('the reattached pane replayed before-7', () => received.slice(from).some(f => f.includes('before-7')))
  await page.locator(LIVE).click()
  await page.keyboard.type("printf 'after-%d\\n' 8")
  await page.keyboard.press('Enter')
  await until('typing after the restart reached the same shell', () => screen().includes('after-8') && screen().includes('before-7'))
  await shoot(page, 'after-restart')
  await context.close()
  await bridge.stop()
  console.log('the daemon restarted under an attached shell; the page reconnected by itself, replayed it and typed into it')
}

await localWalk({ 'daemon restart with replay': daemonRestart })
