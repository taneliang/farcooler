// Every file Gradle downloads for the Android app is checked against a SHA-256
// from this repository (ov-2146). `expo prebuild` writes android/ from Expo's
// template, so this puts three things in it, for the real app and a test build alike:
//
// - gradle-verification.xml as gradle/verification-metadata.xml. Gradle's
//   dependency verification is on, and strict, wherever that file is: a plugin or
//   library that isn't in it, or whose hash differs, stops the build.
// - Gradle's own hash, which its wrapper checks before it runs it.
// - No JDK of Gradle's choosing: React Native's plugin is built with JDK 17, and
//   Gradle would download one with no hash to check. The computer must have it.
//
// README.md, "The native code is pinned", has how to write them again.
const { withDangerousMod, withGradleProperties } = require('expo/config-plugins')
const { copyFileSync, readFileSync, writeFileSync } = require('fs')
const { join } = require('path')

const AUTO_DOWNLOAD = 'org.gradle.java.installations.auto-download'
const PINS = 'gradle-verification.xml'
/// Published at the same address with `.sha256` added.
const GRADLE = {
  url: 'https\\://services.gradle.org/distributions/gradle-9.4.1-bin.zip',
  sha256: '2ab2958f2a1e51120c326cad6f385153bb11ee93b3c216c5fccebfdfbb7ec6cb',
}

/// gradle-wrapper.properties with the hash. Throws when the template asks for another Gradle.
function pinned(properties) {
  const url = /^distributionUrl=(.*)$/m.exec(properties)?.[1].trim()
  if (url !== GRADLE.url) throw new Error(`Expo's template asks for a Gradle that gradle-pins.js has no hash of: ${url}`)
  return `${properties.replace(/^distributionSha256Sum=.*\n?/m, '').trimEnd()}\ndistributionSha256Sum=${GRADLE.sha256}\n`
}

const withInstalledJava = config => withGradleProperties(config, mod => {
  mod.modResults = mod.modResults.filter(line => line.key !== AUTO_DOWNLOAD)
  mod.modResults.push({ type: 'property', key: AUTO_DOWNLOAD, value: 'false' })
  return mod
})

module.exports = config => withDangerousMod(withInstalledJava(config), ['android', mod => {
  const gradle = join(mod.modRequest.platformProjectRoot, 'gradle')
  copyFileSync(join(__dirname, PINS), join(gradle, 'verification-metadata.xml'))
  const wrapper = join(gradle, 'wrapper/gradle-wrapper.properties')
  writeFileSync(wrapper, pinned(readFileSync(wrapper, 'utf8')))
  return mod
}])
Object.assign(module.exports, { PINS, GRADLE, pinned })
