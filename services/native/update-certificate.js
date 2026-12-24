// Which certificate a build may pin for its updates (ov-2159). The temporary
// one, whose key is in GitHub until the owner's own replaces it, says so in its
// name, and only the canary app may trust it. app.config.js asks here, and so
// does everything that signs with it.
const { X509Certificate, createHash } = require('crypto')

const TEMPORARY = 'Far Cooler updates (temporary)'
const CANARY = 'com.farcooler.ios.canary'

/// Whether `pem` is a certificate named temporary.
function temporary(pem) {
  try { return /^CN=.*temporary/im.test(new X509Certificate(pem).subject) } catch { return false }
}

/// Whether the app `bundleIdentifier` may trust updates signed for `pem`.
const mayPin = (pem, bundleIdentifier) => !temporary(pem) || bundleIdentifier === CANARY

/// What names `pem` in the app's config. Expo's fingerprint reads the config but
/// only the certificate's path, so without this a build with a new certificate
/// kept the old runtime, and could run an update the old key had signed.
const mark = pem => createHash('sha256').update(pem.trim()).digest('hex')

module.exports = { TEMPORARY, CANARY, temporary, mayPin, mark }
