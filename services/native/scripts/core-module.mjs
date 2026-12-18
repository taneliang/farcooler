#!/usr/bin/env node
// The core for the hidden DOM component (ov-1963): fc-web, as crates/web/build.sh
// (or test-module.sh) made it, into .fc-web/, which Metro resolves `fc-web` and
// `fc-web-bytes` to (metro.config.js):
//
//   .fc-web/farcooler_web.js   the wasm-bindgen glue, as is but for its default
//                              path (`import.meta.url`, which Metro's bundle has
//                              no use for: the bytes are always handed in)
//   .fc-web/bytes.js           the module itself, as base64 text
//
//   node scripts/core-module.mjs [--from DIR]
//
// DIR is $WEB_WASM_DIR, else crates/web/dist. A module built --module-only is
// not optimized: it is run through wasm-opt -Oz here, with the features
// crates/web/build.sh names, when $WASM_OPT (default wasm-opt) is there.
//
// The bytes go in the bundle, not beside it: a DOM component's page may be a
// file:// URL, which fetch can't read, and an over-the-air update then carries
// the core with the JavaScript that calls it.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const at = process.argv.indexOf('--from')
const from = resolve(at > 0 ? process.argv[at + 1] : process.env.WEB_WASM_DIR ?? join(here, '../../crates/web/dist'))
const out = join(here, '.fc-web')

const glue = readFileSync(join(from, 'farcooler_web.js'), 'utf8')
const fallback = "new URL('farcooler_web_bg.wasm', import.meta.url)"
if (!glue.includes(fallback)) throw new Error(`core-module: ${from}/farcooler_web.js has no default path to replace; wasm-bindgen's glue changed shape`)
let wasm = readFileSync(join(from, 'farcooler_web.wasm'))

const wasmOpt = process.env.WASM_OPT ?? 'wasm-opt'
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'core-module-'))
try {
  const input = join(scratch, 'in.wasm')
  const output = join(scratch, 'out.wasm')
  writeFileSync(input, wasm)
  execFileSync(wasmOpt, ['-Oz', '--enable-bulk-memory', '--enable-nontrapping-float-to-int', '--enable-sign-ext',
    '--enable-mutable-globals', '--enable-reference-types', '--enable-multivalue', '-o', output, input], { stdio: 'inherit' })
  const optimized = readFileSync(output)
  if (optimized.length < wasm.length) wasm = optimized
} catch (e) {
  if (e.code !== 'ENOENT') throw e
  console.warn(`core-module: no ${wasmOpt}; the module goes in as built`)
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'farcooler_web.js'), glue.replace(fallback, 'undefined'))
writeFileSync(join(out, 'bytes.js'), `// fc-web's wasm, from ${from} (scripts/core-module.mjs). Generated; not committed.\nexport default '${wasm.toString('base64')}'\n`)
console.log(JSON.stringify({ from, out, wasmBytes: wasm.length, bundledBytes: Math.ceil(wasm.length / 3) * 4 }))
