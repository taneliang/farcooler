// app.json, and what a test build changes in it (test-build.js, ov-2044): its
// own package name, so it shares no Keystore, passkey or storage with the real
// app, and its own link scheme, so neither app opens the other's links. The
// fingerprint covers both, so a test build's updates never reach the real app.
const { on, PACKAGE, SCHEME } = require('./test-build')

module.exports = ({ config }) => on() ? {
  ...config,
  name: `${config.name} Test`,
  scheme: SCHEME,
  ios: { ...config.ios, bundleIdentifier: PACKAGE },
  android: { ...config.android, package: PACKAGE },
} : config
