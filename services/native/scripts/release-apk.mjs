#!/usr/bin/env node
// May this APK be given to anyone? (ov-2049) Only if every certificate it is
// signed with is listed for its package in proto/android-apps.json, the list
// runners and the app host read. Gradle signs a release with React Native's
// debug key, which is public, so an APK straight from the build is refused.
//
//   node scripts/release-apk.mjs <apk> [--apps <android-apps.json>]
//
// Exits 0 if it may, 1 with the reasons if it may not or can't be read. Needs
// $ANDROID_HOME's build-tools (apksigner, aapt2) and Java.

import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import testBuild from '../test-build.js'

const PRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/

/// The SHA-256 of each certificate `apksigner verify --print-certs` names,
/// written as the list writes them. Its label for a signer differs between
/// versions and signature schemes (`Signer #1`, `V3.0 Signer:`, `Signer
/// (minSdkVersion=…)`), so any is taken but the source stamp's, which says
/// where a file came from and not who may update the app.
export function certificates(printed) {
  const digests = printed.split('\n').filter(line => !/^Source Stamp/i.test(line)).flatMap(line => /certificate SHA-256 digest: ([0-9a-f]{64})\s*$/i.exec(line)?.[1] ?? [])
  return [...new Set(digests)].map(hex => hex.toUpperCase().match(/../g).join(':'))
}

/// Why an APK of `pkg` signed with `certs` may not go out, one line each; none if it may.
export function refusals(pkg, certs, list) {
  const apps = Object.values(list.hosts).flat()
  // Refused whole, as its other readers do (crates/protocol android_apps.rs).
  if (apps.some(app => !app.package || !app.sha256_cert_fingerprints?.length || !app.sha256_cert_fingerprints.every(p => PRINT.test(p)))) return ['android-apps.json has a malformed entry']
  const listed = new Set(apps.filter(app => app.package === pkg).flatMap(app => app.sha256_cert_fingerprints))
  return [
    ...(pkg === testBuild.PACKAGE ? [`${pkg} is the test build, which is never given out`] : []),
    ...(certs.length ? [] : ['apksigner named no signing certificate']),
    ...certs.filter(cert => !listed.has(cert)).map(cert => `its certificate ${cert} is not listed for ${pkg} in proto/android-apps.json`),
  ]
}

function check(apk, appsFile) {
  if (!process.env.ANDROID_HOME) throw new Error('set ANDROID_HOME: this needs its build-tools')
  const versions = join(process.env.ANDROID_HOME, 'build-tools')
  const tools = join(versions, readdirSync(versions).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1))
  const run = (tool, ...args) => execFileSync(join(tools, tool), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  // apksigner fails here if the APK is unsigned or was changed after signing.
  const certs = certificates(run('apksigner', 'verify', '--print-certs', apk))
  const pkg = run('aapt2', 'dump', 'packagename', apk).trim()
  return { pkg, certs, why: refusals(pkg, certs, JSON.parse(readFileSync(appsFile, 'utf8'))) }
}

if (import.meta.main) {
  const [apk, flag, file] = process.argv.slice(2)
  if (!apk || (flag && (flag !== '--apps' || !file))) {
    console.error('usage: release-apk.mjs <apk> [--apps <android-apps.json>]')
    process.exit(2)
  }
  try {
    const { pkg, certs, why } = check(apk, file ?? resolve(import.meta.dirname, '../../../proto/android-apps.json'))
    if (why.length) throw new Error(why.join('\n  '))
    console.log(`${apk}: ${pkg}, signed by ${certs.join(' and ')}, which is listed`)
  } catch (e) {
    console.error(`do not release ${apk}:\n  ${e.message}`)
    process.exit(1)
  }
}
