#!/usr/bin/env node
// The web client's architecture rules (ov-1754; src/client/ARCHITECTURE.md),
// checked from the source with TypeScript's parser:
//
// 1. Layers. A module under src/client/glacier/<layer>/ imports only what its
//    layer may (LAYERS below): values from the layers listed, types also
//    from those in `types`, and only the packages listed.
// 2. Nothing outside glacier/ imports a Glacier module but glacier/app.tsx,
//    and nothing in glacier/ imports the rest of the client, except that the
//    shell, screens and app layers draw with the design system (src/client/ui,
//    ov-1741), which holds no state and imports nothing of the client.
// 3. No module-level mutable state in glacier/: no top-level `let` or `var`,
//    and no top-level `const` holding a new object, array, Map, Set or class
//    instance unless it is frozen (`Object.freeze`). State lives in the store.
// 4. No timers in glacier/ outside the sync layer: no `setInterval` at all,
//    and `setTimeout` only in sync/. One clock, the sync layer's.
// 5. The rest of the client may not add module-level mutable state or
//    `setInterval`s: each file's count may only go down from
//    scripts/glacier-lint-baseline.json. A new file starts at zero.
//
//   node scripts/glacier-lint.mjs [--self-test] [--update-baseline]
//
// --update-baseline writes today's counts where they went down; it refuses to
// raise one.

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'

const here = dirname(fileURLToPath(import.meta.url))
const web = resolve(here, '..')
const CLIENT = join(web, 'src/client')
const GLACIER = join(CLIENT, 'glacier')
const BASELINE = join(here, 'glacier-lint-baseline.json')
/// The design system: Glacier's own components (ov-1741), importable by the
/// layers that draw with it.
const DESIGN_SYSTEM = join(CLIENT, 'ui')
const DRAWS_WITH_DESIGN_SYSTEM = Object.freeze(['shell', 'screens', 'app'])

/// What each layer may import. `values`: layers whose code it may use;
/// `types`: layers it may name types from (and `values`' too); `packages`.
export const LAYERS = Object.freeze({
  protocol: { values: [], types: [], packages: [] },
  store: { values: ['protocol'], types: [], packages: [] },
  sync: { values: ['protocol', 'store'], types: [], packages: [] },
  select: { values: ['protocol', 'store'], types: [], packages: ['react'] },
  route: { values: [], types: [], packages: [] },
  /// markdown-it only parses (components/prose): what is drawn is React's.
  components: { values: [], types: [], packages: ['react', 'markdown-it'] },
  screens: { values: ['select', 'components', 'route'], types: ['store', 'protocol', 'sync'], packages: ['react'] },
  /// The frame (ov-1742): the sidebar, the panel, the pane's modes, the tab
  /// bar, the keyboard map, navigation. It reads through selectors and
  /// writes through actions like a screen, and hosts the screens.
  shell: { values: ['select', 'components', 'route'], types: ['store', 'protocol', 'sync'], packages: ['react'] },
  app: { values: ['*'], types: ['*'], packages: ['react', 'react-dom', 'react-dom/client', '@base-ui/react/csp-provider'] },
})

/// The layer of a file under glacier/: its first directory, or `app` for the
/// files at glacier/'s top.
export function layerOf(file) {
  const parts = relative(GLACIER, file).split(sep)
  return parts.length === 1 ? 'app' : parts[0]
}

function* sources(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name !== 'generated') yield* sources(path)
    } else if (/\.tsx?$/.test(name) && !name.endsWith('.d.ts')) yield path
  }
}

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

/// Every import and re-export of `source`: its specifier, whether only types
/// cross, and its line.
export function importsOf(source) {
  const out = []
  const line = node => source.getLineAndCharacterOfPosition(node.getStart()).line + 1
  for (const node of source.statements) {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const typeOnly = !!clause && (clause.isTypeOnly || (!clause.name && !!clause.namedBindings && ts.isNamedImports(clause.namedBindings)
        && clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(e => e.isTypeOnly)))
      out.push({ spec: node.moduleSpecifier.text, typeOnly, line: line(node) })
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const typeOnly = node.isTypeOnly || (!!node.exportClause && ts.isNamedExports(node.exportClause) && node.exportClause.elements.every(e => e.isTypeOnly))
      out.push({ spec: node.moduleSpecifier.text, typeOnly, line: line(node) })
    }
  }
  return out
}

const FROZEN = new Set(['freeze'])
const isFrozen = init => ts.isCallExpression(init) && ts.isPropertyAccessExpression(init.expression)
  && init.expression.expression.getText() === 'Object' && FROZEN.has(init.expression.name.text)
/// Calls whose result is not state: React's context and memoized components.
const INERT_CALLS = new Set(['createContext', 'memo', 'forwardRef', 'lazy'])

/// Top-level bindings of `source` that hold mutable state: each `let` or
/// `var`, and each `const` initialized with a new object, array or instance
/// that isn't frozen.
export function mutableState(source) {
  const found = []
  const line = node => source.getLineAndCharacterOfPosition(node.getStart()).line + 1
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue
    const flags = statement.declarationList.flags
    for (const decl of statement.declarationList.declarations) {
      const name = decl.name.getText()
      if (!(flags & ts.NodeFlags.Const)) {
        found.push({ name, line: line(decl), why: `top-level ${flags & ts.NodeFlags.Let ? 'let' : 'var'}` })
        continue
      }
      let init = decl.initializer
      while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression?.(init) || ts.isParenthesizedExpression(init))) init = init.expression
      if (!init || isFrozen(init)) continue
      if (ts.isNewExpression(init)) found.push({ name, line: line(decl), why: `top-level const holding new ${init.expression.getText()}` })
      else if (ts.isArrayLiteralExpression(init) || ts.isObjectLiteralExpression(init)) {
        found.push({ name, line: line(decl), why: 'top-level const holding an unfrozen literal (wrap it in Object.freeze)' })
      } else if (ts.isCallExpression(init) && !INERT_CALLS.has(init.expression.getText().split('.').pop())) {
        // A call's result may be anything; only a known-inert one is let through.
        const callee = init.expression.getText()
        if (/^(new|create|make)[A-Z]|Map$|Set$|Store$/.test(callee.split('.').pop())) {
          found.push({ name, line: line(decl), why: `top-level const holding ${callee}(…)` })
        }
      }
    }
  }
  return found
}

/// Calls to `setInterval` and `setTimeout` anywhere in `source`.
export function timersOf(source) {
  const found = []
  const visit = node => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText().replace(/^(window|globalThis|self)\./, '')
      if (callee === 'setInterval' || callee === 'setTimeout') {
        found.push({ timer: callee, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/// Problems with one Glacier file.
export function lintGlacier(file, text) {
  const source = parse(file, text)
  const layer = layerOf(file)
  const rules = LAYERS[layer]
  const problems = []
  const at = (line, what) => problems.push(`${relative(web, file)}:${line}: ${what}`)
  if (!rules) {
    at(1, `${layer}/ is not a layer (ARCHITECTURE.md names them: ${Object.keys(LAYERS).join(', ')})`)
    return problems
  }
  for (const { spec, typeOnly, line } of importsOf(source)) {
    if (!spec.startsWith('.')) {
      if (!rules.packages.includes(spec)) at(line, `the ${layer} layer may not import the package '${spec}'`)
      continue
    }
    const target = resolve(dirname(file), spec)
    if ((target === DESIGN_SYSTEM || target.startsWith(DESIGN_SYSTEM + sep)) && DRAWS_WITH_DESIGN_SYSTEM.includes(layer)) continue
    if (!target.startsWith(GLACIER + sep)) {
      at(line, `Glacier may not import the rest of the client ('${spec}'); move what it needs into a layer`)
      continue
    }
    const to = layerOf(target + '.ts')
    if (to === layer) continue
    const allowed = rules.values.includes('*') || rules.values.includes(to) || (typeOnly && (rules.types.includes('*') || rules.types.includes(to)))
    if (!allowed) at(line, `the ${layer} layer may not import ${typeOnly ? 'types from' : ''} the ${to} layer ('${spec}')`.replace('  ', ' '))
  }
  for (const state of mutableState(source)) at(state.line, `module-level mutable state '${state.name}' (${state.why}); keep it in the store`)
  for (const { timer, line } of timersOf(source)) {
    if (timer === 'setInterval') at(line, 'setInterval: no screen polls; the sync layer hears the runner')
    else if (layer !== 'sync') at(line, 'setTimeout outside the sync layer: the sync layer owns the one clock')
  }
  return problems
}

/// Counts that may only go down, for one file outside Glacier, and its
/// imports of Glacier modules other than app.tsx.
export function lintLegacy(file, text) {
  const source = parse(file, text)
  const problems = []
  for (const { spec, line } of importsOf(source)) {
    if (!spec.startsWith('.')) continue
    const target = resolve(dirname(file), spec)
    if (target.startsWith(GLACIER + sep) && !/glacier[\\/]app(\.tsx?)?$/.test(target)) {
      problems.push(`${relative(web, file)}:${line}: import Glacier through glacier/app, not '${spec}'`)
    }
  }
  return {
    problems,
    counts: { state: mutableState(source).length, intervals: timersOf(source).filter(t => t.timer === 'setInterval').length },
  }
}

function main() {
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'))
  const problems = []
  const now = {}
  for (const file of sources(CLIENT)) {
    const text = readFileSync(file, 'utf8')
    if (file.startsWith(GLACIER + sep)) {
      problems.push(...lintGlacier(file, text))
      continue
    }
    const key = relative(CLIENT, file).split(sep).join('/')
    const { problems: found, counts } = lintLegacy(file, text)
    problems.push(...found)
    now[key] = counts
    const was = baseline.files[key] ?? { state: 0, intervals: 0 }
    if (counts.state > was.state) {
      problems.push(`src/client/${key}: ${counts.state} module-level mutable bindings, more than the ${was.state} it had; new state goes in Glacier's store (ARCHITECTURE.md)`)
    }
    if (counts.intervals > was.intervals) {
      problems.push(`src/client/${key}: ${counts.intervals} setInterval calls, more than the ${was.intervals} it had; no new per-screen timers (ARCHITECTURE.md)`)
    }
  }
  if (args.includes('--update-baseline')) {
    const files = {}
    for (const [key, counts] of Object.entries(now)) {
      const was = baseline.files[key]
      if (was && (counts.state > was.state || counts.intervals > was.intervals)) continue
      if (counts.state || counts.intervals) files[key] = counts
    }
    writeFileSync(BASELINE, JSON.stringify({ ...baseline, files: Object.fromEntries(Object.entries(files).sort()) }, null, 2) + '\n')
    console.log(`glacier-lint: baseline written (${Object.keys(files).length} files)`)
  }
  for (const problem of problems) console.log(problem)
  const total = Object.values(now).reduce((sum, c) => sum + c.state, 0)
  const intervals = Object.values(now).reduce((sum, c) => sum + c.intervals, 0)
  console.log(`glacier-lint: ${problems.length ? `${problems.length} problems` : 'ok'} (the old client holds ${total} module-level mutable bindings and ${intervals} setIntervals)`)
  process.exit(problems.length ? 1 : 0)
}

function selfTest() {
  const g = (path, text) => lintGlacier(join(GLACIER, path), text)
  const cases = [
    ['store may import protocol', g('store/a.ts', "import { KINDS } from '../protocol/messages'"), 0],
    ['store may not import sync', g('store/a.ts', "import { Sync } from '../sync/sync'"), 1],
    ['screens may import sync types', g('screens/a.tsx', "import type { Sync } from '../sync/sync'"), 0],
    ['screens may not import sync values', g('screens/a.tsx', "import { Sync } from '../sync/sync'"), 1],
    ['screens may not import protocol values', g('screens/a.tsx', "import { topicKey } from '../protocol/messages'"), 1],
    ['inline type-only names count as types', g('screens/a.tsx', "import { type Store } from '../store/store'"), 0],
    ['components may not read the store', g('components/list/a.tsx', "import type { Store } from '../../store/store'"), 1],
    ['protocol may not import react', g('protocol/a.ts', "import { useState } from 'react'"), 1],
    ['glacier may not import the old client', g('screens/a.tsx', "import { shell } from '../../shell/store'"), 1],
    ['the design system index index counts', g('shell/a.tsx', "import { Button } from '../../ui'"), 0],
    ['the shell layer may use the design system', g('shell/a.tsx', "import { Button } from '../../ui/button'"), 0],
    ['screens may use the design system', g('screens/a.tsx', "import { Icon } from '../../ui/states'"), 0],
    ['the store may not use the design system', g('store/a.ts', "import { Icon } from '../../ui/states'"), 1],
    ['components stay free of the design system', g('components/a.tsx', "import { Icon } from '../../ui/states'"), 1],
    ['the shell may use selectors and routes', g('shell/a.tsx', "import { useSelector } from '../select/hooks'\nimport { parseRoute } from '../route/route'"), 0],
    ['the shell may not import sync values', g('shell/a.tsx', "import { Sync } from '../sync/sync'"), 1],
    ['the shell may not hold a timer', g('shell/a.tsx', 'setTimeout(() => {}, 5)'), 1],
    ['app may import anything in glacier', g('app.tsx', "import { Sync } from './sync/sync'\nimport { createRoot } from 'react-dom/client'"), 0],
    ['an unknown layer', g('widgets/a.ts', ''), 1],
    ['top-level let', g('store/a.ts', 'let current = 0'), 1],
    ['top-level Map', g('store/a.ts', 'const cache = new Map()'), 1],
    ['top-level literal', g('store/a.ts', 'const seen = []'), 1],
    ['frozen literal', g('store/a.ts', "const KINDS = Object.freeze(['a'] as const)"), 0],
    ['a factory singleton', g('store/a.ts', 'const store = createStore()'), 1],
    ['createContext is inert', g('select/a.ts', "import { createContext } from 'react'\nconst C = createContext(null)"), 0],
    ['functions and primitives', g('store/a.ts', 'const N = 3\nconst f = () => 1\nfunction g() { let x = 1; return x }'), 0],
    ['setInterval anywhere', g('sync/a.ts', 'setInterval(() => {}, 5)'), 1],
    ['setTimeout in sync', g('sync/a.ts', 'setTimeout(() => {}, 5)'), 0],
    ['setTimeout in a screen', g('screens/a.tsx', 'window.setTimeout(() => {}, 5)'), 1],
  ]
  const legacy = lintLegacy(join(CLIENT, 'x.ts'), "import { Board } from './glacier/screens/Board'\nlet a = 1\nconst m = new Map()\nsetInterval(() => {}, 1)")
  cases.push(['legacy imports Glacier through app only', legacy.problems, 1])
  cases.push(['legacy counts', [legacy.counts.state === 2, legacy.counts.intervals === 1].filter(ok => !ok), 0])
  cases.push(['legacy may import glacier/app', lintLegacy(join(CLIENT, 'x.ts'), "import { mountGlacier } from './glacier/app'").problems, 0])
  let failed = 0
  for (const [what, problems, expected] of cases) {
    const ok = problems.length === expected
    if (!ok) failed++
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(problems)}`}`)
  }
  console.log(`glacier-lint self-test: ${failed ? `${failed} failed` : 'ok'}`)
  process.exit(failed ? 1 : 0)
}

const args = process.argv.slice(2)
if (args.includes('--self-test')) selfTest()
else main()
