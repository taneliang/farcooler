// The app's Metro, with a stand-in for react-native-screens' Split.Host, which has no web (split-host.tsx): scripts/split-walk.mjs.
const path = require('path')
const config = require('../../metro.config.js')

const resolveRequest = config.resolver.resolveRequest
module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) =>
  name === 'react-native-screens/experimental' ? { type: 'sourceFile', filePath: path.join(__dirname, 'split-host.tsx') } : resolveRequest(context, name, platform) } }
