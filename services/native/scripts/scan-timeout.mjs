#!/usr/bin/env node
// Gives Expo's scan for @ExpoModule classes time to finish on a slow Mac (ov-2307). expo-modules-autolinking stops it
// after 5 s, which GitHub's Macs can exceed, and has no setting for that: the build then fails, because the classes of
// expo-application and expo-modules-core are only found by the scan. A scan that fails or hangs still fails the build,
// by name.
//
//   node scripts/scan-timeout.mjs
//
// Run before `pod install`, which pods.mjs does for every Apple build but the split view's trial (split.sh, mac.sh). It
// edits the installed package, so after each `npm ci` it is applied again. Not from a postinstall: package.json's
// scripts are in the app's fingerprint, and phones would stop taking updates.
//
// Once an Expo update changes the line, this fails, and so does test/scan-timeout.test.mjs, on any computer. Then look
// whether Expo's own limit is long enough now.

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

/// Far longer than a scan takes anywhere it works, and short enough that a hung one ends the build.
export const LIMIT = 120_000
const THEIRS = 'timeout: 5000\n'
const OURS = `timeout: ${LIMIT}\n`

/// The autolinking that the app's `expo` uses, as its Podfile finds it.
export function scanner(app) {
  const expo = createRequire(join(app, 'package.json')).resolve('expo/package.json')
  return join(dirname(createRequire(expo).resolve('expo-modules-autolinking/package.json')), 'build/platforms/apple/moduleScanner.js')
}

export function allowSlowScan(file) {
  const text = readFileSync(file, 'utf8')
  if (text.includes(OURS)) return
  if (text.split(THEIRS).length !== 2) {
    throw new Error(`${file} no longer limits its module scan the way scripts/scan-timeout.mjs expects (ov-2307). Update that script.`)
  }
  writeFileSync(file, text.replace(THEIRS, OURS))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) allowSlowScan(scanner(resolve(import.meta.dirname, '..')))
