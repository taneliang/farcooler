#!/usr/bin/env node
// The web client's architecture rules (ov-1754; src/client/ARCHITECTURE.md),
// checked from the source with TypeScript's parser:
//
// 1. Layers. A module under src/client/glacier/<layer>/, or under
//    services/glacier-core/src/<layer>/ (the model: protocol, store, sync and
//    select, shared with services/native, ov-1961), imports only what its layer
//    may (LAYERS below): values from the layers listed, types also from those
//    in `types`, and only the packages listed. The model is imported as
//    '@farcooler/glacier-core/<layer>/<file>'.
//    A screen drawn in React Native on every platform (ov-2005) lives in
//    services/native/src/shared, and only the screens and shell layers import
//    it, as '@farcooler/screens/<file>': a screen to hand it the web's kit, the
//    shell for the one Frame (ov-2025).
// 2. Nothing outside glacier/ imports a Glacier module but glacier/app.tsx,
//    and nothing in glacier/ imports the rest of the client, except that the
//    shell, screens and app layers draw with the design system (src/client/ui,
//    ov-1741), which holds no state and imports nothing of the client. The
//    model imports nothing outside services/glacier-core: no DOM, no
//    react-dom, nothing of the web client.
// 3. No module-level mutable state in glacier/ or glacier-core: no top-level
//    `let` or `var`, and no top-level `const` holding a new object, array,
//    Map, Set or class instance unless it is frozen (`Object.freeze`). State
//    lives in the store.
// 4. No timers in glacier/ or glacier-core outside the sync layer: no
//    `setInterval` at all, and `setTimeout` only in sync/. One clock, the sync
//    layer's.
// 5. The rest of the client may not add module-level mutable state or
//    `setInterval`s: each file's count may only go down from
//    scripts/glacier-lint-baseline.json. A new file starts at zero.
//
// 6. Of services/native, the web reads only src/shared (ov-2238). The app's
//    packages aren't installed where the web is built, so any other file of
//    the app's fails there on the app's own tsconfig, though it builds on a
//    machine that has them. So the web's source and tests, services/common,
//    glacier-core and the shared screens import code only from each other.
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
/// The model Glacier shares with services/native (ov-1961), and the name it is
/// imported by (the web build, vitest, tsc and Metro each map it to CORE).
const CORE = resolve(web, '../glacier-core/src')
export const CORE_PACKAGE = '@farcooler/glacier-core'
/// The screens and the frame shared with services/native (ov-2005, ov-2025), for the layers that draw them.
export const SCREENS_PACKAGE = '@farcooler/screens'
/// Rule 6: the folders whose files the web bundles or its tests load, which may import only from each other.
const SCREENS = resolve(web, '../native/src/shared')
const WEB_READS = Object.freeze([join(web, 'src'), join(web, 'test'), resolve(web, '../common'), CORE, SCREENS])
/// What else they may name: the web's own other files, the repository's tests and scripts, and data from anywhere
/// (JSON, or a file's text), which needs no tsconfig or packages.
const WEB_ALSO_READS = Object.freeze([web, resolve(web, '../../test'), resolve(web, '../../scripts')])
const DATA = /\.json$|\?raw$/
const CORE_LAYERS = Object.freeze(['protocol', 'store', 'sync', 'select'])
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

/// The layer of a file under glacier/ or glacier-core/src: its first directory,
/// or `app` for the files at glacier/'s top (and `.` for glacier-core's top,
/// which is no layer).
export function layerOf(file) {
  if (file.startsWith(CORE + sep)) {
    const parts = relative(CORE, file).split(sep)
    return parts.length === 1 ? '.' : parts[0]
  }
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
  const inCore = file.startsWith(CORE + sep)
  const rules = LAYERS[layer]
  const problems = []
  const at = (line, what) => problems.push(`${relative(web, file)}:${line}: ${what}`)
  if (!rules || (inCore ? !CORE_LAYERS.includes(layer) : CORE_LAYERS.includes(layer))) {
    const here = inCore ? `glacier-core/src/${layer}/ is not a layer of the model (${CORE_LAYERS.join(', ')})` : `${layer}/ is not a layer (ARCHITECTURE.md names them: ${Object.keys(LAYERS).filter(l => !CORE_LAYERS.includes(l)).join(', ')}; ${CORE_LAYERS.join(', ')} live in services/glacier-core)`
    at(1, here)
    return problems
  }
  for (const { spec, typeOnly, line } of importsOf(source)) {
    let target
    if (spec.startsWith(CORE_PACKAGE + '/')) {
      target = join(CORE, spec.slice(CORE_PACKAGE.length + 1))
    } else if (!spec.startsWith('.')) {
      if ((layer === 'screens' || layer === 'shell') && spec.startsWith(SCREENS_PACKAGE + '/')) continue
      if (!rules.packages.includes(spec)) at(line, `the ${layer} layer may not import the package '${spec}'`)
      continue
    } else {
      target = resolve(dirname(file), spec)
      if (!inCore && (target === DESIGN_SYSTEM || target.startsWith(DESIGN_SYSTEM + sep)) && DRAWS_WITH_DESIGN_SYSTEM.includes(layer)) continue
      if (inCore ? !target.startsWith(CORE + sep) : !target.startsWith(GLACIER + sep)) {
        at(line, inCore
          ? `the model may import nothing outside services/glacier-core ('${spec}'); no DOM, no web client`
          : `Glacier may not import the rest of the client ('${spec}'); move what it needs into a layer`)
        continue
      }
      if (!inCore && CORE_LAYERS.includes(layerOf(target + '.ts'))) {
        at(line, `import the model as '${CORE_PACKAGE}/<layer>/<file>', not '${spec}'`)
        continue
      }
    }
    if (!(target.startsWith(CORE + sep) || target.startsWith(GLACIER + sep))) continue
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

/// Rule 6, for one file the web reads: what it imports, in any form (`import()`, `require` and types too), from outside
/// the folders the web may read.
export function lintReach(file, text) {
  const problems = []
  for (const { fileName: spec, pos } of ts.preProcessFile(text, true, true).importedFiles) {
    const target = spec.startsWith('.') ? resolve(dirname(file), spec)
      : spec.startsWith(SCREENS_PACKAGE + '/') ? join(SCREENS, spec.slice(SCREENS_PACKAGE.length + 1))
      : spec.startsWith(CORE_PACKAGE + '/') ? join(CORE, spec.slice(CORE_PACKAGE.length + 1))
      : null
    if (!target || DATA.test(spec) || [...WEB_READS, ...WEB_ALSO_READS].some(dir => target === dir || target.startsWith(dir + sep))) continue
    const line = text.slice(0, pos).split('\n').length
    problems.push(`${relative(web, file)}:${line}: the web may not read '${spec}': outside services/web it reads only services/common, glacier-core and services/native/src/shared; move what it needs there`)
  }
  return problems
}

/// Counts that may only go down, for one file outside Glacier, and its
/// imports of Glacier modules other than app.tsx.
export function lintLegacy(file, text) {
  const source = parse(file, text)
  const problems = []
  for (const { spec, line } of importsOf(source)) {
    if (spec.startsWith(CORE_PACKAGE + '/')) {
      problems.push(`${relative(web, file)}:${line}: import Glacier through glacier/app, not '${spec}'`)
      continue
    }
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
  for (const dir of WEB_READS) {
    for (const name of readdirSync(dir, { recursive: true })) {
      if (/\.[cm]?[jt]sx?$/.test(name)) problems.push(...lintReach(join(dir, name), readFileSync(join(dir, name), 'utf8')))
    }
  }
  for (const file of [...sources(CLIENT), ...sources(CORE)]) {
    const text = readFileSync(file, 'utf8')
    if (file.startsWith(GLACIER + sep) || file.startsWith(CORE + sep)) {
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
  const c = (path, text) => lintGlacier(join(CORE, path), text)
  const P = CORE_PACKAGE
  const cases = [
    ['store may import protocol', c('store/a.ts', "import { KINDS } from '../protocol/messages'"), 0],
    ['store may not import sync', c('store/a.ts', "import { Sync } from '../sync/sync'"), 1],
    ['screens may import sync types', g('screens/a.tsx', `import type { Sync } from '${P}/sync/sync'`), 0],
    ['screens may not import sync values', g('screens/a.tsx', `import { Sync } from '${P}/sync/sync'`), 1],
    ['screens may not import protocol values', g('screens/a.tsx', `import { topicKey } from '${P}/protocol/messages'`), 1],
    ['inline type-only names count as types', g('screens/a.tsx', `import { type Store } from '${P}/store/store'`), 0],
    ['components may not read the store', g('components/list/a.tsx', `import type { Store } from '${P}/store/store'`), 1],
    ['protocol may not import react', c('protocol/a.ts', "import { useState } from 'react'"), 1],
    ['select may import react', c('select/a.ts', "import { useState } from 'react'"), 0],
    ['the model may not import react-dom', c('select/a.ts', "import { createRoot } from 'react-dom/client'"), 1],
    ['the model may not import the web client', c('select/a.ts', "import { shell } from '../../../web/src/client/shell/store'"), 1],
    ['the model may not import glacier', c('select/a.ts', "import { Board } from '../../../web/src/client/glacier/app'"), 1],
    ['glacier-core has only the model layers', c('screens/a.tsx', ''), 1],
    ['glacier-core has no files at its top', c('a.ts', ''), 1],
    ['glacier has no model layers of its own', g('store/a.ts', ''), 1],
    ['glacier may not reach the model by a relative path', g('screens/a.tsx', "import { Store } from '../store/store'"), 1],
    ['glacier may not import the old client', g('screens/a.tsx', "import { shell } from '../../shell/store'"), 1],
    ['the design system index index counts', g('shell/a.tsx', "import { Button } from '../../ui'"), 0],
    ['the shell layer may use the design system', g('shell/a.tsx', "import { Button } from '../../ui/button'"), 0],
    ['the shell may draw the shared frame', g('shell/a.tsx', "import { Frame } from '@farcooler/screens/Frame'"), 0],
    ['components may not draw a shared screen', g('components/a.tsx', "import { Frame } from '@farcooler/screens/Frame'"), 1],
    ['screens may use the design system', g('screens/a.tsx', "import { Icon } from '../../ui/states'"), 0],
    ['the store may not use the design system', c('store/a.ts', "import { Icon } from '../../../web/src/client/ui/states'"), 1],
    ['components stay free of the design system', g('components/a.tsx', "import { Icon } from '../../ui/states'"), 1],
    ['the shell may use selectors and routes', g('shell/a.tsx', `import { useSelector } from '${P}/select/hooks'\nimport { parseRoute } from '../route/route'`), 0],
    ['the shell may not import sync values', g('shell/a.tsx', `import { Sync } from '${P}/sync/sync'`), 1],
    ['the shell may not hold a timer', g('shell/a.tsx', 'setTimeout(() => {}, 5)'), 1],
    ['app may import anything in glacier', g('app.tsx', `import { Sync } from '${P}/sync/sync'\nimport { createRoot } from 'react-dom/client'`), 0],
    ['an unknown layer', g('widgets/a.ts', ''), 1],
    ['top-level let', c('store/a.ts', 'let current = 0'), 1],
    ['top-level Map', c('store/a.ts', 'const cache = new Map()'), 1],
    ['top-level literal', c('store/a.ts', 'const seen = []'), 1],
    ['frozen literal', c('store/a.ts', "const KINDS = Object.freeze(['a'] as const)"), 0],
    ['a factory singleton', c('store/a.ts', 'const store = createStore()'), 1],
    ['createContext is inert', c('select/a.ts', "import { createContext } from 'react'\nconst C = createContext(null)"), 0],
    ['functions and primitives', c('store/a.ts', 'const N = 3\nconst f = () => 1\nfunction g() { let x = 1; return x }'), 0],
    ['setInterval anywhere', c('sync/a.ts', 'setInterval(() => {}, 5)'), 1],
    ['setTimeout in sync', c('sync/a.ts', 'setTimeout(() => {}, 5)'), 0],
    ['setTimeout in select', c('select/a.ts', 'setTimeout(() => {}, 5)'), 1],
    ['setTimeout in a screen', g('screens/a.tsx', 'window.setTimeout(() => {}, 5)'), 1],
  ]
  const legacy = lintLegacy(join(CLIENT, 'x.ts'), "import { Board } from './glacier/screens/Board'\nlet a = 1\nconst m = new Map()\nsetInterval(() => {}, 1)")
  cases.push(['legacy imports Glacier through app only', legacy.problems, 1])
  cases.push(['legacy counts', [legacy.counts.state === 2, legacy.counts.intervals === 1].filter(ok => !ok), 0])
  cases.push(['legacy may not import the model', lintLegacy(join(CLIENT, 'x.ts'), `import { Store } from '${P}/store/store'`).problems, 1])
  cases.push(['legacy may import glacier/app', lintLegacy(join(CLIENT, 'x.ts'), "import { mountGlacier } from './glacier/app'").problems, 0])
  const r = (path, text) => lintReach(resolve(web, path), text)
  cases.push(['a shared screen may not import the rest of the app', r('../native/src/shared/Needs.tsx', "import { MAYBE_SENT } from '../drafts/words'"), 1])
  cases.push(['nor load it later', r('../native/src/shared/Needs.tsx', "const words = import('../drafts/words')"), 1])
  cases.push(['nor re-export it', r('../native/src/shared/words.ts', "export * from '../drafts/words'"), 1])
  cases.push(['a shared screen may import shared files, the model and packages', r('../native/src/shared/Needs.tsx', `import { a } from './words'\nimport { b } from '${P}/select/needs'\nimport { View } from 'react-native'`), 0])
  cases.push(['the web may not import the rest of the app', r('src/client/a.ts', "import { a } from '../../../native/src/prose'"), 1])
  cases.push(['nor through the shared name', r('src/client/a.ts', `import { a } from '${SCREENS_PACKAGE}/../prose'`), 1])
  cases.push(['a web test may not either', r('test/a.test.ts', "import { a } from '../../native/src/prose'"), 1])
  cases.push(['data may come from anywhere', r('test/a.test.ts', "import a from '../../native/app.json'\nimport b from '../../relay/wrangler.toml?raw'"), 0])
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
