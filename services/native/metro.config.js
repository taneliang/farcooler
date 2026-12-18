// Metro for the spike (ov-1945). Glacier's source stays where it is, in
// services/web, unchanged: Metro watches it, and every package it imports
// resolves from this app's node_modules, so there is one React.
const path = require('path')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const glacier = path.resolve(__dirname, '../web/src')
config.watchFolders = [...(config.watchFolders ?? []), glacier]
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
config.resolver.disableHierarchicalLookup = true
module.exports = config
