// The app's Metro with its own columns on a stand-in for the system's split view (ov-2285, app-host.tsx), so that
// scripts/nav-walk.mjs walks src/wiring/split.tsx in Chrome: every tap, Back and turn, as the model has them.
//
//   EXPO_OVERRIDE_METRO_CONFIG=test/split/app-metro.config.js npx expo export --platform web --output-dir DIR
const path = require('path')
const config = require('../../metro.config.js')

const own = path.resolve(__dirname, '../..'), host = path.join(__dirname, 'app-host.tsx')
const INSTEAD = { [path.join(own, 'src/screens/split.ts')]: host, [path.join(own, 'modules/fc-device/split-column.ts')]: host, [path.join(own, 'src/wiring/column-room.tsx')]: host }
const resolveRequest = config.resolver.resolveRequest
module.exports = { ...config, resolver: { ...config.resolver, resolveRequest: (context, name, platform) => {
  if (name === 'react-native-screens/experimental') return { type: 'sourceFile', filePath: host }
  const found = resolveRequest(context, name, platform)
  return INSTEAD[found.filePath] ? { ...found, filePath: INSTEAD[found.filePath] } : found
} } }
