// What `expo prebuild` must have written for the real app (ov-2049): no
// cleartext traffic, updates over https, and no Android backup of its data. A
// config plugin that runs after every other one and reads the project's own
// files, so a setting any plugin or template changed is caught too. Prebuild
// fails if one is wrong. A test build (test-build.js) is let off: it talks to
// the local test setup over http.
const { AndroidConfig, IOSConfig, withFinalizedMod } = require('expo/config-plugins')
const plist = require('@expo/plist').default
const { readFileSync } = require('fs')
const { on } = require('./test-build')

const https = url => /^https:\/\/[^/]/.test(url ?? '')

/// What is wrong with a parsed AndroidManifest.xml, one line each.
function androidFaults(manifest) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest)
  const url = AndroidConfig.Manifest.getMainApplicationMetaDataValue(manifest, 'expo.modules.updates.EXPO_UPDATE_URL')
  return [
    app.$['android:usesCleartextTraffic'] !== 'false' && 'android:usesCleartextTraffic is not false',
    // It would overrule usesCleartextTraffic, and nothing here reads it.
    app.$['android:networkSecurityConfig'] && 'android:networkSecurityConfig is set, and may allow cleartext',
    app.$['android:allowBackup'] !== 'false' && 'android:allowBackup is not false',
    !https(url) && `the update URL is not https: ${url}`,
  ].filter(Boolean)
}

/// The same for iOS: `info` is Info.plist, `updates` is Expo.plist.
function iosFaults(info, updates) {
  const { NSExceptionDomains, ...ats } = info.NSAppTransportSecurity ?? {}
  return [
    ...Object.keys(ats).filter(key => key.startsWith('NSAllows') && ats[key]).map(key => `${key} is on`),
    ...Object.keys(NSExceptionDomains ?? {}).map(domain => `NSExceptionDomains names ${domain}`),
    !https(updates.EXUpdatesURL) && `the update URL is not https: ${updates.EXUpdatesURL}`,
  ].filter(Boolean)
}

const faultsIn = {
  android: async root => androidFaults(await AndroidConfig.Manifest.readAndroidManifestAsync(await AndroidConfig.Paths.getAndroidManifestAsync(root))),
  ios: async root => {
    const read = file => plist.parse(readFileSync(file, 'utf8'))
    return iosFaults(read(IOSConfig.Paths.getInfoPlistPath(root)), read(IOSConfig.Paths.getExpoPlistPath(root)))
  },
}

module.exports = config => on() ? config : Object.keys(faultsIn).reduce((c, platform) => withFinalizedMod(c, [platform, async mod => {
  const faults = await faultsIn[platform](mod.modRequest.projectRoot)
  if (faults.length) throw new Error(`${platform}/ is not fit for a real build (release-profile.js):\n${faults.map(f => `  - ${f}`).join('\n')}\nFix app.json, or set FC_TEST_BUILD=1 for a test build.`)
  return mod
}]), config)
Object.assign(module.exports, { androidFaults, iosFaults })
