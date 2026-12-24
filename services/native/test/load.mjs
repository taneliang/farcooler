/// A file of the app's as a module, with `had` for what it imports. JSX comes out as `{ type, props }`, so a component
/// can be asked what it draws with no renderer.

import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import ts from 'typescript'

const app = resolve(import.meta.dirname, '..')

export function load(file, had) {
  const { outputText } = ts.transpileModule(readFileSync(join(app, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } })
  const jsx = (type, props, key) => ({ type, props, ...(key !== undefined && { key }) })
  const all = { 'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' }, react: { createContext: () => ({ Provider: 'Provider' }) }, ...had }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(name => all[name] ?? {}, module, module.exports)
  return module.exports
}
