// The app's Metro, with a stand-in for the native tab bar, which has no web (page.tsx).
const path = require('path')
const config = require('../../metro.config.js')

const resolveRequest = config.resolver.resolveRequest
module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) =>
  name === '@react-navigation/bottom-tabs/unstable' ? { type: 'sourceFile', filePath: path.join(__dirname, 'android-tabs.tsx') } : resolveRequest(context, name, platform) } }
