// The app's Metro, with stand-ins for the native tab bar and its safe area, which have no web (page.tsx), and with the
// phones' tab navigator in place of the web export's own. A ticket's embedded pages are drawn in the page itself.
const path = require('path')
const config = require('../../metro.config.js')

const resolveRequest = config.resolver.resolveRequest
const at = file => ({ type: 'sourceFile', filePath: path.join(__dirname, file) })
module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) =>
  name === '@react-navigation/bottom-tabs/unstable' || name === 'react-native-screens/experimental' ? at('system-tabs.tsx')
    : /\/dom\/pages$/.test(name) ? at('embedded.tsx')
    : /\/tab-navigator$/.test(name) ? at('../../src/wiring/tab-navigator.tsx') : resolveRequest(context, name, platform) } }
