// Metro for the app (ov-1945, ov-1961). Glacier's model is services/glacier-core,
// imported as '@farcooler/glacier-core/<layer>/<file>' (tsconfig.json's `paths`
// says the same to tsc). Until the Needs and Board screens are native (ov-1945's
// plan, tickets 9 and 10) the DOM components draw the web client's own screens,
// imported as '@farcooler/web-client/<file>' from services/web/src/client, which
// stays where it is. Metro watches both, and every package either imports
// resolves from this app's node_modules, so there is one React.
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
}
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
config.resolver.disableHierarchicalLookup = true
module.exports = config
