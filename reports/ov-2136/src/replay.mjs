#!/usr/bin/env node
// ov-2136: the last ten native tickets' diffs, laid over the app as it is split now.
//
//   node reports/ov-2136/src/replay.mjs [--hunks]
//
// Each changed line of the old App.tsx goes to the file that now holds it: the same line, else the nearest one by its
// words, else what MOVED says of a hunk that has neither. `--hunks` prints where each hunk went, to be read against the
// diffs. An import goes with what uses it, so a hunk of imports alone counts for nothing. A hunk whose lines are in two
// files counts for both. Files besides App.tsx are where the tickets changed them.
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 })
/// The last commit before the split.
const BASE = 'a702de9f5'
const TICKETS = ['ov-2115', 'ov-2112', 'ov-2111', 'ov-2089', 'ov-2130', 'ov-2137', 'ov-2103', 'ov-2114', 'ov-2139', 'ov-2113']
const APP = 'services/native/src/App.tsx'
const src = 'services/native/src'
/// The nearest line is the wrong one for these: `ticket hunk`, as --hunks names them.
const MOVED = JSON.parse(readFileSync(join(import.meta.dirname, 'moved.json'), 'utf8'))

const files = [APP, ...['wiring', 'wiring/screens'].flatMap(dir => readdirSync(join(root, src, dir)).filter(f => /\.tsx?$/.test(f)).map(f => `${src}/${dir}/${f}`)), `${src}/screens/Home.tsx`, `${src}/screens/Runner.tsx`]
const skip = line => !/\w/.test(line) || /^import /.test(line)
const lines = files.flatMap(file => readFileSync(join(root, file), 'utf8').split('\n').map(l => l.trim()).filter(l => !skip(l)).map(text => ({ file, text, words: new Set(text.match(/\w+/g)) })))
const near = text => {
  const words = new Set(text.match(/\w+/g))
  let best = { score: 0 }
  for (const line of lines) {
    const both = [...words].filter(w => line.words.has(w)).length
    const score = line.text === text ? 2 : both / (words.size + line.words.size - both)
    if (score > best.score) best = { score, file: line.file }
  }
  return best
}

const touched = new Map(), lost = []
for (const ticket of TICKETS) {
  const before = new Set(), after = new Set(), hunks = { before: 0, after: 0 }
  for (const commit of git('log', '--reverse', '--format=%h', `--grep=^${ticket}:`, BASE, '--', 'services/native').split('\n').filter(Boolean)) {
    for (const file of git('show', '--format=', '--name-only', commit).split('\n').filter(f => f.startsWith('services/native/'))) {
      before.add(file)
      if (file !== APP) after.add(file)
    }
    for (const hunk of git('show', '--format=', '-U0', commit, '--', APP).split(/^@@ /m).slice(1)) {
      const at = `${ticket} ${commit} ${hunk.match(/\+(\d+)/)[1]}`
      const body = hunk.split('\n').slice(1).filter(l => /^[-+]/.test(l)).map(l => [l[0], l.slice(1).trim()]).filter(([, l]) => !skip(l))
      const added = body.filter(([sign]) => sign === '+')
      const found = (added.length ? added : body).map(([, l]) => near(l)).filter(f => f.score >= 0.5)
      const to = body.length === 0 ? [] : MOVED[at] ?? [...new Set(found.map(f => f.file))].map(f => f.slice(src.length + 1))
      if (body.length && !to.length) lost.push(`${at} went nowhere: say where in moved.json\n${hunk}`)
      if (body.length) hunks.before++
      if (to.includes('App.tsx')) hunks.after++
      for (const f of to) after.add(`${src}/${f}`)
      if (process.argv.includes('--hunks') && body.length) console.log(`${at}${MOVED[at] ? ' (by hand)' : ''} -> ${to.join(', ')}\n    ${(added[0] ?? body[0])[1].slice(0, 150)}`)
    }
  }
  touched.set(ticket, { before, after, hunks })
}
if (lost.length) throw new Error(lost.join('\n'))

for (const [ticket, { hunks }] of touched) if (hunks.before) console.log(`${ticket}: ${hunks.before} places in App.tsx, now ${hunks.after}`)

const meet = when => {
  const by = new Map()
  for (const [ticket, sets] of touched) for (const file of sets[when]) by.set(file, [...(by.get(file) ?? []), ticket])
  return [...by].filter(([, who]) => who.length > 1).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))
}
for (const when of ['before', 'after']) {
  const all = meet(when)
  const code = all.filter(([file]) => file.startsWith(src))
  console.log(`\n${when}: ${touched.size} tickets; App.tsx changed by ${[...touched].filter(([, s]) => s[when].has(APP)).length}; ${new Set(code.flatMap(([, who]) => who)).size} share a file of the app's code; ${code.length} such files`)
  for (const [file, who] of all) console.log(`  ${who.length}  ${file.replace('services/native/', '')}  ${who.join(' ')}`)
}
