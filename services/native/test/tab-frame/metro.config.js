// The app's Metro, with stand-ins for the native tab bar and its safe area, which have no web (page.tsx), and with the
// phones' tab navigator in place of the web export's own.
const path = require('path')
const config = require('../../metro.config.js')

const resolveRequest = config.resolver.resolveRequest
const at = file => ({ type: 'sourceFile', filePath: path.join(__dirname, file) })
module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) =>
  name === '@react-navigation/bottom-tabs/unstable' || name === 'react-native-screens/experimental' ? at('system-tabs.tsx')
    : /\/tab-navigator$/.test(name) ? at('../../src/wiring/tab-navigator.tsx') : resolveRequest(context, name, platform) } }
