// Whether this is a test build (ov-2044): FC_TEST_BUILD=1, off by default.
// app.config.js gives a test build its own package name and link scheme, and
// metro.config.js puts the test setup (src/test-setup) in its bundle. Both read
// it here, at `expo prebuild` and again when the native build bundles.
const { existsSync, readdirSync, readFileSync } = require('fs')
const { join } = require('path')

const PACKAGE = 'dev.farcooler.spike.test'
const SCHEME = 'farcooler-spike-test'
/// The local test setup (local/server.mjs) as an emulator reaches it: its own
/// alias for the computer it runs on, and cleartext (ov-2049).
const ORIGIN = 'http://10.0.2.2:8787'
const on = (env = process.env) => env.FC_TEST_BUILD === '1'

/// Refuses to put the test setup in the real app: android/ or ios/ was
/// prebuilt without the flag, and the bundle is being built with it.
function checkPrebuilt(app, platform) {
  const file = platform === 'android' ? join(app, 'android/app/build.gradle')
    : join(app, 'ios', (existsSync(join(app, 'ios')) ? readdirSync(join(app, 'ios')) : []).find(f => f.endsWith('.xcodeproj')) ?? '', 'project.pbxproj')
  if (existsSync(file) && !readFileSync(file, 'utf8').includes(PACKAGE)) {
    throw new Error(`FC_TEST_BUILD=1, but ${platform}/ was prebuilt as the real app: run \`FC_TEST_BUILD=1 npx expo prebuild --clean\` first`)
  }
}

module.exports = { PACKAGE, SCHEME, ORIGIN, on, checkPrebuilt }
