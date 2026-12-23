// app.json is the real app. This is what a test build changes in it
// (test-build.js, ov-2044): its own package name, so it shares no Keystore,
// passkey or storage with the real app; its own link scheme, so neither app
// opens the other's links; and the local test setup's updates address, with the
// cleartext HTTP that needs (ov-2049). On an iPhone it asks for canary's passkeys
// alone (ov-2053). The fingerprint covers all of them, so a test build's updates
// never reach the real app.
const { existsSync } = require('fs')
const { resolve } = require('path')
const { on, ORIGIN, PACKAGE, SCHEME } = require('./test-build')

const cleartext = plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties'
  ? [plugin[0], { ...plugin[1], android: { ...plugin[1].android, usesCleartextTraffic: true } }]
  : plugin

const app = config => on() ? {
  ...config,
  name: `${config.name} Test`,
  scheme: SCHEME,
  updates: { ...config.updates, url: `${ORIGIN}/api/manifest` },
  ios: {
    ...config.ios,
    bundleIdentifier: PACKAGE,
    associatedDomains: ['webcredentials:app.canary.farcooler.com'],
    infoPlist: { ...config.ios.infoPlist, NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true } },
  },
  // The account's sign-in comes back to the real app alone.
  android: { ...config.android, package: PACKAGE, scheme: undefined },
  plugins: config.plugins.map(cleartext),
} : config

/// A build that has no certificate to pin takes no updates at all (ov-2067):
/// until the owner commits certs/certificate.pem (README.md), a TestFlight
/// build runs only the JavaScript it was built with.
const updates = ({ updates: { codeSigningCertificate, codeSigningMetadata, ...rest }, ...config }) => ({
  ...config,
  updates: existsSync(resolve(__dirname, codeSigningCertificate)) ? { ...rest, codeSigningCertificate, codeSigningMetadata } : { ...rest, enabled: false },
})

module.exports = ({ config }) => updates(app(config))
