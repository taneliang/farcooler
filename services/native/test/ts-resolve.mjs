// Node's loader for the app's TypeScript outside Metro (ov-1964): glacier-core
// imports its files without extensions and by the `@farcooler/glacier-core/`
// name (metro.config.js and tsconfig.json map it, and the web client's), so a specifier Node can't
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
/// The web client's own files the app's native half runs (ov-2022).
const webClient = new URL('../../web/src/client/', import.meta.url)
const packages = { '@farcooler/glacier-core/': core, '@farcooler/web-client/': webClient }

export async function resolve(specifier, context, next) {
  let target = specifier
  const ours = Object.keys(packages).find(name => specifier.startsWith(name))
  if (ours) target = new URL(specifier.slice(ours.length), packages[ours]).href
  // The web's `glacier/app` is its screens, which Node can't load. All its link takes from it at run time is the clock's.
  else if (specifier === './glacier/app' && context.parentURL?.startsWith(webClient.href)) target = new URL('sync/clock.ts', core).href
  else if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) target = new URL(specifier, context.parentURL).href
  // Metro and esbuild take a JSON file as it is; Node wants to be told.
  if (target.endsWith('.json') && target.startsWith('file:') && context.parentURL?.startsWith(webClient.href)) {
    return { ...await next(target, { ...context, importAttributes: { type: 'json' } }), importAttributes: { type: 'json' } }
  }
  if (target.startsWith('file:') && !/\.[cm]?[jt]sx?$/.test(target)) {
    for (const ext of ['.ts', '.tsx']) {
      if (existsSync(fileURLToPath(target + ext))) return next(target + ext, context)
    }
  }
  if (target === specifier && !specifier.startsWith('.') && !specifier.includes(':') && (context.parentURL?.startsWith(core.href) || context.parentURL?.startsWith(webClient.href))) {
    return next(specifier, { ...context, parentURL: import.meta.url })
  }
  return next(target === specifier ? specifier : target, context)
}
