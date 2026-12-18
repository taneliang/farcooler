// The web client's build (build.sh): src/client into dist/.
//
//   dist/index.html        the shell, naming each hashed file below
//   dist/version.json      { build, channel, files }, which an open tab polls
//   dist/a/<name>.<hash>.<ext>   app.js, shared-worker.js, app.css
//   dist/a/<name>.<hash>.wasm.br   the wasm module, as brotli only (src/assets.ts)
//   dist/a/app-icon-<size>.<hash>.png|webp, app.<hash>.webmanifest   the app icon
//
// A hash is the first 16 hex digits of the file's SHA-256, so a name never
// changes content and the Worker can cache it for a year.
//
// The wasm module comes from WEB_WASM_DIR, which crates/web/build.sh fills
// (built for the same --channel): farcooler_web.wasm and its wasm-bindgen glue
// farcooler_web.js. The .wasm file is hashed first so app.js can name it
// (__WASM__); the .js is bundled into app.js, so the page loads nothing it
// didn't name at boot.
//
// Vite bundles app.js (React, Base UI and React Router with the rest; ov-1510)
// as ONE module: no chunk is ever loaded later, for the same reason the wasm
// isn't, since a deploy replaces every hashed file. The stylesheets are
// concatenated in cascade order, tokens first.
//
// The shared connection's SharedWorker (src/client/shared, ov-1898) is a second
// script, with the wasm glue in it: app.js starts it by its hashed name
// (__SHARED_WORKER__) and hands it the module's bytes.
//
// The app icon is the product's (src/client/icons, copied from the apps'
// AppIcon artwork): favicon, apple-touch-icon, the manifest's icons, and the
// sidebar's mark (__ICONS__).

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { brotliCompressSync, constants } from 'node:zlib'

import { build } from 'vite'

import { glacierCore } from './glacier-core.mjs'
import { shellHtml, styles } from './styles.mjs'
import { themes } from './token-lint.mjs'

const args = process.argv.slice(2)
const flag = name => {
  const at = args.indexOf(name)
  return at >= 0 ? args[at + 1] : undefined
}
const channel = flag('--channel') ?? 'canary'
if (channel !== 'canary' && channel !== 'stable') {
  console.error(`build: --channel is canary or stable, not ${channel}`)
  process.exit(2)
}
const buildId = flag('--build') ?? process.env.GITHUB_SHA ?? 'dev'
if (!/^[A-Za-z0-9._-]{1,64}$/.test(buildId)) {
  console.error('build: --build is a commit or a short name')
  process.exit(2)
}

const out = process.env.WEB_DIST_DIR ?? 'dist'
rmSync(out, { recursive: true, force: true })
mkdirSync(join(out, 'a'), { recursive: true })

const files = {}
/// Each emitted file's Subresource Integrity value, for index.html's
/// `{{integrity:<name>}}`: the browser refuses the script or stylesheet unless
/// its bytes are these (ov-1590), on top of the CSP naming its URL.
const integrity = {}
const hashOf = bytes => createHash('sha256').update(bytes).digest('hex').slice(0, 16)
function emit(name, ext, bytes) {
  const file = `a/${name}.${hashOf(bytes)}.${ext}`
  writeFileSync(join(out, file), bytes)
  files[`${name}.${ext}`] = `/${file}`
  integrity[`${name}.${ext}`] = `sha384-${createHash('sha384').update(bytes).digest('base64')}`
}

const wasmDir = process.env.WEB_WASM_DIR
const WASM = ['farcooler_web']
const GLUE = ['farcooler_web.js']
const missing = wasmDir ? [...WASM.map(n => `${n}.wasm`), ...GLUE].filter(f => !existsSync(join(wasmDir, f))) : ['WEB_WASM_DIR']
if (missing.length) {
  console.error(`build: missing ${missing.join(', ')}; run crates/web/build.sh --channel ${channel} --out <dir> and set WEB_WASM_DIR=<dir>`)
  process.exit(2)
}
for (const name of WASM) {
  const raw = readFileSync(join(wasmDir, `${name}.wasm`))
  const file = `a/${name}.${hashOf(raw)}.wasm`
  const br = brotliCompressSync(raw, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 11,
      [constants.BROTLI_PARAM_LGWIN]: 22,
      [constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
    },
  })
  writeFileSync(join(out, `${file}.br`), br)
  files[`${name}.wasm`] = `/${file}`
}

const ICONS = [
  { file: 'app-icon-32.png', size: 32 },
  { file: 'app-icon-64.png', size: 64 },
  { file: 'app-icon-180.png', size: 180 },
  { file: 'app-icon-192.png', size: 192 },
  { file: 'app-icon-512.webp', size: 512 },
]
for (const { file } of ICONS) {
  const [name, ext] = file.split('.')
  emit(name, ext, readFileSync(join('src/client/icons', file)))
}
// The window's surface, from the tokens, so the splash matches the page.
const windowColor = themes(readFileSync('src/client/tokens.css', 'utf8')).light.vars.get('--bg-app')
const manifest = {
  name: 'Far Cooler',
  short_name: 'Far Cooler',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: windowColor,
  theme_color: windowColor,
  icons: ICONS.filter(i => i.size >= 192).map(({ file, size }) => ({
    src: files[file], sizes: `${size}x${size}`, type: file.endsWith('.webp') ? 'image/webp' : 'image/png',
  })),
}
emit('app', 'webmanifest', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'))

/// Bundle `input` as ONE minified module.
async function bundle(input, define) {
  const bundled = await build({
    configFile: false,
    logLevel: 'warn',
    mode: 'production',
    esbuild: { jsx: 'automatic' },
    resolve: { alias: { ...glacierCore.alias, 'fc-web': resolve(wasmDir, 'farcooler_web.js') }, dedupe: glacierCore.dedupe },
    define,
    build: {
      write: false,
      target: 'es2022',
      minify: 'esbuild',
      modulePreload: false,
      copyPublicDir: false,
      reportCompressedSize: false,
      chunkSizeWarningLimit: 4096,
      rollupOptions: {
        input,
        output: { format: 'es', inlineDynamicImports: true, entryFileNames: 'app.js' },
        // Base UI marks its modules "use client" for server rendering, which
        // this client-only page never does.
        onwarn: (warning, warn) => { if (warning.code !== 'MODULE_LEVEL_DIRECTIVE') warn(warning) },
      },
    },
  })
  const chunks = [bundled].flat().flatMap(out => out.output).filter(out => out.type === 'chunk')
  if (chunks.length !== 1) throw new Error(`build: Vite made ${chunks.length} scripts of ${input}, not one`)
  return Buffer.from(chunks[0].code)
}
// It names no build, so tabs on either side of a deploy that left it alone
// still share one worker.
emit('shared-worker', 'js', await bundle('src/client/shared/worker.ts', {}))
emit('app', 'js', await bundle('src/client/app.ts', {
  __BUILD__: JSON.stringify(buildId),
  __CHANNEL__: JSON.stringify(channel),
  __WASM__: JSON.stringify({ web: files['farcooler_web.wasm'] }),
  __SHARED_WORKER__: JSON.stringify(files['shared-worker.js']),
  __ICONS__: JSON.stringify({ mark: files['app-icon-64.png'] }),
}))
emit('app', 'css', styles())

let html = shellHtml()
html = html.replace(/\{\{(integrity:)?([a-z0-9_.-]+)\}\}/g, (_, sri, key) => {
  if (!files[key]) throw new Error(`index.html names ${key}, which the build didn't make`)
  return sri ? integrity[key] : files[key]
})
writeFileSync(join(out, 'index.html'), html)
writeFileSync(join(out, 'version.json'), JSON.stringify({ build: buildId, channel, files }, null, 2) + '\n')
console.log(`built ${channel} ${buildId}: ${Object.values(files).join(' ')}`)
