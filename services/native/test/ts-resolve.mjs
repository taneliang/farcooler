// Node's loader for the app's TypeScript outside Metro (ov-1964): glacier-core
// imports its files without extensions and by the `@farcooler/glacier-core/`
// name (metro.config.js and tsconfig.json map it), so a specifier Node can't
// find as it is is tried as `.ts`. A package glacier-core imports (React, for
// its hooks) is the app's, as Metro finds it. Used by the tests and scripts/runner-walk.mjs:
//
//   node --import ./test/ts-resolve.mjs --experimental-transform-types ...
import { existsSync } from 'node:fs'
import { register } from 'node:module'
import { fileURLToPath } from 'node:url'

if (!globalThis.__fcResolve) {
  globalThis.__fcResolve = true
  register(import.meta.url)
}

const core = new URL('../../glacier-core/src/', import.meta.url)

export async function resolve(specifier, context, next) {
  let target = specifier
  if (specifier.startsWith('@farcooler/glacier-core/')) target = new URL(specifier.slice('@farcooler/glacier-core/'.length), core).href
  else if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) target = new URL(specifier, context.parentURL).href
  if (target.startsWith('file:') && !/\.[cm]?[jt]sx?$/.test(target)) {
    for (const ext of ['.ts', '.tsx']) {
      if (existsSync(fileURLToPath(target + ext))) return next(target + ext, context)
    }
  }
  if (target === specifier && !specifier.startsWith('.') && !specifier.includes(':') && context.parentURL?.startsWith(core.href)) {
    return next(specifier, { ...context, parentURL: import.meta.url })
  }
  return next(target === specifier ? specifier : target, context)
}
