// The app's Metro, with stand-ins for the native tab bar and its safe area, which have no web (page.tsx).
const path = require('path')
const config = require('../../metro.config.js')

const resolveRequest = config.resolver.resolveRequest
module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) =>
  name === '@react-navigation/bottom-tabs/unstable' || name === 'react-native-screens/experimental' ? { type: 'sourceFile', filePath: path.join(__dirname, 'system-tabs.tsx') } : resolveRequest(context, name, platform) } }
