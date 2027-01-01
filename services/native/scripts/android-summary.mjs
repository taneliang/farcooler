#!/usr/bin/env node
// The Android job's summary (native.yml, ov-2043), as Markdown: what the
// device said, from each walk's log of the local test setup, which runner the
// pane was shot against, each step's time, and what still needs a phone.
//
//   node scripts/android-summary.mjs <walk dir>
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { FRAMES_SAY } from './parts-walk.mjs'

const dir = process.argv[2]
const read = path => existsSync(path) ? readFileSync(path, 'utf8') : null
const json = path => { try { return JSON.parse(read(path)) } catch { return null } }
const said = (walk, what) => {
  const entry = json(join(dir, walk, 'local-log.json'))?.filter(e => e.what === what).at(-1)
  return entry ? `${entry.ok ? 'ok' : 'refused'}: ${entry.text}${entry.detail ? ` (${entry.detail})` : ''}` : 'not reached'
}
// lock-walk.sh's own words for one go: how many tries were stopped, and what it held against it, a control that didn't get out included.
const locked = name => {
  const text = read(join(dir, 'lock', `${name}.txt`))
  if (text === null) return 'not reached'
  const lines = text.trim().split('\n')
  const tries = lines.filter(l => /^(stopped|GOT OUT) /.test(l))
  const rest = lines.filter(l => !/^(stopped |control |page \d)/.test(l))
  return `${tries.filter(l => l.startsWith('stopped')).length} of 14 tries stopped${rest.length ? `; **failed**: ${rest.join('; ')}` : ''}`
}
const pane = existsSync(join(dir, 'pane')) ? readdirSync(join(dir, 'pane')) : []
const shots = pane.filter(name => name.endsWith('.png')).sort()

const lines = ['### Android emulator walk', '',
  `- **Session key** (Keystore): ${said('signin', 'device: sessionKey')}`,
  `- **Passkey, no provider on the image**: ${said('signin', 'device: passkey')} (\`no_provider\` is expected)`,
  `- **Passkey, through the test provider**: ${said('passkey', 'device: passkey')}`,
  `- **Page lock, the installed build's pages**: ${locked('lock-embedded')}`,
  `- **Page lock, an update's pages**: ${locked('lock-updated')}`,
  `- **Orchestrator pane**: ${shots.length ? shots.map(name => `\`${name}\``).join(', ') : 'no shots'}`,
  ...['phone', 'tablet'].map(form => {
    const parts = json(join(dir, 'parts', `parts-${form}.json`))
    return `- **Native parts, ${form}** (ov-2088): ${parts ? parts.failures.length ? `**failed**: ${parts.failures.map(f => f.split('\n')[0]).join('; ')}` : 'ok' : 'not reached'}${Object.entries(parts?.results ?? {}).map(([name, r]) => `; ${name} \`${JSON.stringify(r)}\``).join('')}`
  }),
  ...['phone', 'tablet'].flatMap(form => (json(join(dir, 'parts', `parts-${form}.json`))?.lost ?? []).map(each => `- **Lost to the emulator, ${form}**, and no fault of the app: ${each}`)),
  `- ${FRAMES_SAY}`,
  `- ${read(join(dir, 'pane', 'runner.txt'))?.trim() ?? 'The pane\'s runner did not start.'}`,
  '', 'Still a phone\'s to show: Google\'s own passkey, the site\'s real assetlinks.json entry, and a hardware-backed key.', '']
const timing = process.env.RUNNER_TEMP && json(join(process.env.RUNNER_TEMP, 'timing.json'))
if (timing) {
  lines.push('| Step | Seconds |', '|---|---|', ...Object.entries(timing).map(([step, seconds]) => `| ${step} | ${seconds} |`))
  if (process.env.STARTED) lines.push(`| total | ${Math.round(Date.now() / 1000) - Number(process.env.STARTED)} |`)
}
console.log(lines.join('\n'))
