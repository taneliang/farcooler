// A GitHub workflow as its jobs, for the tests to ask what runs, not how the file
// is laid out (ov-2166). No package: a landing check runs workflows.test.mjs with
// Node and the Python whose `yaml` scripts/ci-lock-check.py already needs.

import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const folder = resolve(import.meta.dirname, '../../../.github/workflows')
export const readWorkflow = name => JSON.parse(execFileSync('python3', ['-c', 'import json, sys, yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf8"))))', resolve(folder, name)], { encoding: 'utf8' }))

export const needsOf = job => [job.needs ?? []].flat()
export const stepsWith = (job, command) => (job.steps ?? []).filter(step => command.test(step.run ?? ''))

const TOKEN = /\s+|'(?:[^']|'')*'|[A-Za-z_][\w-]*(?:\.[A-Za-z_][\w-]*)*|&&|\|\||==|!=|[!()]/y
/// What GitHub makes of an expression. One with anything this doesn't know throws.
function evaluate(expression, context, status = {}) {
  const values = []
  let code = ''
  const put = value => { code += `v[${values.push(value) - 1}]` }
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < expression.length;) {
    const at = TOKEN.lastIndex
    const token = TOKEN.exec(expression)?.[0]
    if (!token) throw new Error(`can't read \`${expression.slice(at)}\``)
    if (token[0] === "'") put(token.slice(1, -1).replaceAll("''", "'"))
    else if (/^\w/.test(token)) {
      if (expression[TOKEN.lastIndex] === '(') {
        if (!status[token]) throw new Error(`doesn't know ${token}()`)
        put(status[token])
      } else if (token === 'true' || token === 'false') put(token === 'true')
      // GitHub reads what isn't there as empty.
      else put(token.split('.').reduce((value, key) => value?.[key], context) ?? '')
    } else code += token
  }
  return new Function('v', `return ${code}`)(values)
}
const STATUS = /\b(?:success|failure|cancelled|always)\(/
const inside = text => String(text).trim().replace(/^\$\{\{([^]*)\}\}$/, '$1').trim()

/// One run of the workflow: {job: 'success' | 'failure' | 'skipped'}. `ends` says how a
/// job goes if it runs: whether it `fails`, and what its steps put out, by step id.
/// A job sees only the jobs it needs, and is skipped once any before it isn't green,
/// unless its `if:` asks for a status itself, as on GitHub. No run here is cancelled.
export function runOf({ jobs }, { github, inputs = {}, ends = {} }) {
  const done = {}
  const before = name => new Set(needsOf(jobs[name]).flatMap(need => [need, ...before(need)]))
  const run = name => {
    if (done[name]) return
    const job = jobs[name]
    needsOf(job).forEach(run)
    const results = [...before(name)].map(other => done[other].result)
    const status = {
      always: () => true, cancelled: () => false, failure: () => results.includes('failure'),
      success: () => results.every(result => result === 'success'),
    }
    const asked = inside(job.if ?? 'success()')
    const needs = Object.fromEntries(needsOf(job).map(need => [need, done[need]]))
    const goes = (STATUS.test(asked) || status.success()) && evaluate(asked, { github, inputs, needs }, status)
    if (!goes) return void (done[name] = { result: 'skipped', outputs: {} })
    const { fails = false, steps = {} } = ends[name] ?? {}
    const outputs = Object.fromEntries(Object.entries(job.outputs ?? {}).map(([key, value]) =>
      [key, /^\$\{\{/.test(value) ? evaluate(inside(value), { steps: Object.fromEntries(Object.entries(steps).map(([id, out]) => [id, { outputs: out }])) }) : String(value)]))
    done[name] = { result: fails ? 'failure' : 'success', outputs }
  }
  Object.keys(jobs).forEach(run)
  return Object.fromEntries(Object.entries(done).map(([name, { result }]) => [name, result]))
}
