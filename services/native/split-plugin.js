// The app's columns are the system's split view on Apple's devices with room for two (ov-2285, src/wiring/split.tsx).
// react-native-screens 4 leaves its split view out of its pod unless this is set as the pod is read. In the Podfile, so
// that every build has it, whoever runs `pod install`: Xcode's, scripts/mac.sh's and scripts/pods.mjs's.
// package.json has the pod compiled here (`buildFromSource`): Expo's ready-made copy never has the split view.
const { withPodfile } = require('expo/config-plugins')

const LINE = "ENV['RNS_GAMMA_ENABLED'] = '1' # split-plugin.js\n"

module.exports = config => withPodfile(config, mod => {
  mod.modResults.contents = split(mod.modResults.contents)
  return mod
})
const split = podfile => podfile.startsWith(LINE) ? podfile : LINE + podfile
Object.assign(module.exports, { split })
