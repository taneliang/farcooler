// Metro for the app (ov-1945, ov-1961). Glacier's model is services/glacier-core,
// imported as '@farcooler/glacier-core/<layer>/<file>' (tsconfig.json's `paths`
// says the same to tsc). Needs you is one screen for the app and the web
// (src/shared, ov-2005), which the web imports as '@farcooler/screens/<file>':
// the DOM component that draws the web's Board reaches it that way too. Until
// the Board is native (ov-1945's plan, ticket 10) that DOM component draws the
// web client's own screen, imported as '@farcooler/web-client/<file>' from
// services/web/src/client, which stays where it is. Metro watches both, and
// every package either imports resolves from this app's node_modules, so there
// is one React.
//
// `fc-web` and `fc-web-bytes` are the core's wasm and its glue for the hidden DOM
// component (src/dom/GlacierCore.tsx, ov-1963), which scripts/core-module.mjs
// writes into .fc-web/.
const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const core = path.resolve(__dirname, '../glacier-core/src')
const webClient = path.resolve(__dirname, '../web/src/client')
config.watchFolders = [...(config.watchFolders ?? []), core, webClient]
config.resolver.extraNodeModules = {
  ...(config.resolver.extraNodeModules ?? {}),
  '@farcooler/glacier-core': core,
  '@farcooler/web-client': webClient,
  '@farcooler/screens': path.resolve(__dirname, 'src/shared'),
}
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
config.resolver.disableHierarchicalLookup = true
const fcWeb = { 'fc-web': 'farcooler_web.js', 'fc-web-bytes': 'bytes.js' }
const resolveRequest = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, name, platform) => {
  if (name in fcWeb) return { type: 'sourceFile', filePath: path.resolve(__dirname, '.fc-web', fcWeb[name]) }
  return (resolveRequest ?? context.resolveRequest)(context, name, platform)
}
module.exports = config
