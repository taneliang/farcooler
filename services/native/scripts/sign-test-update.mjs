#!/usr/bin/env node
// Sign a test build's update for the emulator walk (scripts/android-walk.sh),
// with the throwaway key whose certificate the walk's APK pins. It asks
// nothing, so it signs a test build's update only (test-build.js, ov-2044),
// which has a runtime and package of its own that no real app takes. A
// release is signed by local/sign.mjs and nothing else (ov-2047).
//
//   node scripts/sign-test-update.mjs <update dir> --key <throwaway.pem> [--origin http://10.0.2.2:8787]
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'

import { keyOutsideRepo } from '../local/sign.mjs'
import { signUpdate } from '../local/signing.mjs'

const { PACKAGE } = createRequire(import.meta.url)('../test-build.js')
const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback }
const dir = resolve(process.argv[2])
const { expoClient } = JSON.parse(readFileSync(join(dir, 'published.json'), 'utf8'))
if (expoClient?.android?.package !== PACKAGE || expoClient?.ios?.bundleIdentifier !== PACKAGE) {
  console.error('sign-test-update: not a test build\'s update; a release is signed with local/sign.mjs')
  process.exit(1)
}
const platforms = signUpdate(dir, { runtime: basename(dirname(dir)), origin: flag('--origin', 'http://10.0.2.2:8787'), privateKeyPem: readFileSync(keyOutsideRepo(flag('--key')), 'utf8') })
console.log(JSON.stringify({ dir, platforms, signed: true }))
