// Metro for the app (ov-1945, ov-1961). Glacier's model is services/glacier-core,
// imported as '@farcooler/glacier-core/<layer>/<file>' (tsconfig.json's `paths`
// says the same to tsc). Needs you, the Board, Landings, the Plan and a ticket's
// page are one screen each for the app and the web (src/shared, ov-2005,
// ov-2071 to ov-2074), which the web imports as '@farcooler/screens/<file>'. The hidden core reads a
// runner by the web client's own link, imported as
// '@farcooler/web-client/<file>' from services/web/src/client, which reaches
// those screens by that name too; a ticket's terminal and review are the web
// client's own as well (src/dom/GlacierTerminal.tsx, GlacierChanges.tsx).
// Metro watches both, and every package either imports resolves from this
// app's node_modules, so there is one React.
//
// `fc-web` and `fc-web-bytes` are the core's wasm and its glue for the hidden DOM
// component (src/dom/GlacierCore.tsx, ov-1963), which scripts/core-module.mjs
// writes into .fc-web/.
//
// Every web view in the app is src/dom/web-view.tsx, locked, and every DOM
// component's page starts with src/dom/page.tsx, which sets its policy
// (ov-2046, src/dom/lock.ts). Expo's own web view for DOM components has no
// such locks, so it is left out: a component that asks for it fails to draw.
//
// src/shared/web.ts says a bundle is the web client; none of Metro's is, so each
// gets web.app.ts (ov-2025).
//
// src/test-setup holds nothing in a normal build; a test build (test-build.js,
// ov-2044) gets its on.tsx instead.
const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')
const testBuild = require('./test-build')

const config = getDefaultConfig(__dirname)
const core = path.resolve(__dirname, '../glacier-core/src')
const webClient = path.resolve(__dirname, '../web/src/client')
// The Android builds a passkey may sign from, which the web client's pin checks read (ov-2022).
const proto = path.resolve(__dirname, '../../proto')
config.watchFolders = [...(config.watchFolders ?? []), core, webClient, proto]
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules ?? {}),
  '@farcooler/glacier-core': core,
  '@farcooler/web-client': webClient,
  '@farcooler/screens': path.resolve(__dirname, 'src/shared'),
}
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
config.resolver.disableHierarchicalLookup = true
// Another folder than .fc-web holds them for a check with no wasm (test/test-build.test.mjs).
const fcWebDir = path.resolve(__dirname, process.env.FC_WEB_DIR ?? '.fc-web')
if (process.env.FC_WEB_DIR) config.watchFolders.push(fcWebDir)
const testSetup = path.resolve(__dirname, 'src/test-setup')
// A native build bundles with `export:embed`; its android/ or ios/ must be the test build's too.
if (testBuild.on() && process.argv.includes('export:embed')) testBuild.checkPrebuilt(__dirname, process.argv[process.argv.indexOf('--platform') + 1])
const fcWeb = { 'fc-web': 'farcooler_web.js', 'fc-web-bytes': 'bytes.js' }
const locked = { native: path.resolve(__dirname, 'src/dom/web-view.tsx'), web: path.resolve(__dirname, 'src/dom/page.tsx') }
/// The page lock's control, which has to have no lock (ov-2065). In a test build only.
const unlocked = path.join(testSetup, 'Unlocked.tsx')
/// The lock's file for `name`, or null. The files that lock are the ones given the real thing.
const lock = (from, name, platform) => {
  const web = platform === 'web'
  if (!web && name === '@expo/dom-webview') return { type: 'empty' }
  if (name !== (web ? 'expo/dom/internal' : 'react-native-webview')) return null
  const filePath = web ? locked.web : locked.native
  if (!web && testBuild.on() && from === unlocked) return null
  return from === filePath ? null : { type: 'sourceFile', filePath }
}
const resolveRequest = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, name, platform) => {
  if (name in fcWeb) return { type: 'sourceFile', filePath: path.join(fcWebDir, fcWeb[name]) }
  const held = lock(context.originModulePath, name, platform)
  if (held) return held
  const found = (resolveRequest ?? context.resolveRequest)(context, name, platform)
  if (testBuild.on() && found.filePath === path.join(testSetup, 'index.ts')) return { ...found, filePath: path.join(testSetup, 'on.tsx') }
  if (testBuild.on() && found.filePath === path.join(testSetup, 'columns.ts')) return { ...found, filePath: path.join(testSetup, 'columns-on.ts') }
  if (found.filePath === path.join(__dirname, 'src/shared/web.ts')) return { ...found, filePath: path.join(__dirname, 'src/shared/web.app.ts') }
  return found
}
module.exports = config
