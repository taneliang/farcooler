// The app bundled for app-walk.mjs (ov-2104): services/native's own Metro
// config, with a stand-in for the three things only a phone has. Everything
// else in the bundle is the app's own code.
//
//   expo-secure-store   localStorage
//   expo-web-browser    the sign-in sheet: the walk answers it
//   modules/fc-device   the Secure Enclave and passkeys: the walk's Node side
// React Navigation's own native link handling is used in place of its web one.
//
// Expo reads it through EXPO_OVERRIDE_METRO_CONFIG, so nothing in the app changes.
const path = require('path')
const native = process.env.WALK_NATIVE
const config = require(path.join(native, 'metro.config.js'))
const stand = name => ({ type: 'sourceFile', filePath: path.join(__dirname, 'stand-ins', name) })
config.watchFolders = [...config.watchFolders, path.join(__dirname, 'stand-ins')]
const inner = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, name, platform) => {
  if (name === 'expo-secure-store') return stand('secure-store.js')
  if (name === 'expo-web-browser') return stand('web-browser.js')
  if (/(^|\/)modules\/fc-device$/.test(name)) return stand('fc-device.js')
  // Links as the phone follows them: the web's would read the address bar, and never lands on The runner.
  if (name === './useLinking' && context.originModulePath.includes('@react-navigation/native/')) return inner(context, './useLinking.native', platform)
  return inner(context, name, platform)
}
module.exports = config
