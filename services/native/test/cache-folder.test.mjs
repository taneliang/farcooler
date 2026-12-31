// The app's folders in the system's cache (ov-2264), over a real folder: the pictures', the kept lists' and the window's own files,
// with a stand-in for expo-file-system. On a Mac that cache is every program's, so what another left there has to stay.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { after, test } from 'node:test'

import * as sha2 from '@noble/hashes/sha2.js'
import * as utils from '@noble/hashes/utils.js'

import * as vaults from '../src/kept/vault.ts'
import { load } from './load.mjs'

const ID = 'com.farcooler.ios.canary'
const scratch = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-cache-'))
after(() => rmSync(scratch, { recursive: true, force: true }))

class Entry {
  constructor(...parts) { this.path = join(...parts.map(part => part.path ?? part)) }
  get name() { return basename(this.path) }
  get uri() { return `file://${this.path}` }
  get exists() { return existsSync(this.path) }
  delete() { rmSync(this.path, { recursive: true }) }
}
class Directory extends Entry {
  create() { mkdirSync(this.path, { recursive: true }) }
  list() { return readdirSync(this.path).map(name => new Entry(this, name)) }
}
class File extends Entry {
  async write(bytes) { writeFileSync(this.path, bytes) }
  textSync() { return readFileSync(this.path, 'utf8') }
  async bytes() { return new Uint8Array(readFileSync(this.path)) }
}

/// The app's modules over a cache that has another program's `pictures` and `kept`, and what its own last run left.
function app(name, Platform, applicationId = ID) {
  const cache = join(scratch, name)
  const put = (...at) => { const file = join(cache, ...at); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, 'x') }
  for (const folder of ['pictures', 'kept']) {
    put(folder, 'theirs')
    put(ID, folder, 'last-run')
  }
  const files = { Directory, File, Paths: { cache: new Directory(cache) } }
  const folder = load('src/cache-folder.ts', { 'expo-application': { applicationId }, 'expo-file-system': files, 'react-native': { Platform } })
  const { savePicture } = load('src/picture-file.ts', { 'expo-file-system': files, './cache-folder': folder })
  const keys = new Map()
  const { vault } = load('src/kept/native.ts', {
    'expo-file-system': files, '../cache-folder': folder, './vault': vaults, '@noble/hashes/sha2.js': sha2, '@noble/hashes/utils.js': utils,
    'expo-secure-store': { getItem: key => keys.get(key) ?? null, setItem: (key, value) => { keys.set(key, value) } },
    'expo-crypto': {
      AESEncryptionKey: { generate: async () => ({ encoded: async () => 'key' }), import: async key => key },
      aesEncryptAsync: async bytes => ({ combined: async () => bytes }), aesDecryptAsync: async bytes => bytes,
      AESSealedData: { fromCombined: bytes => bytes },
    },
  })
  /// mac/kept.ts as a launch loads it, with nothing read yet.
  const launch = () => load('src/mac/kept.ts', { 'expo-file-system': files, '../cache-folder': folder })
  const all = () => readdirSync(cache, { recursive: true, withFileTypes: true }).filter(each => each.isFile()).map(each => relative(cache, join(each.parentPath, each.name))).sort()
  return { cache, savePicture, vault, launch, all }
}

const MAC = { OS: 'ios', isMacCatalyst: true }
const file = runner => utils.bytesToHex(sha2.sha256(utils.utf8ToBytes(runner)))

test('on a Mac the app deletes and writes only under its own name, and another program\'s files stay', async () => {
  const { cache, savePicture, vault, all } = app('mac', MAC)
  const { uri, remove } = await savePicture(new Uint8Array([1]), 'png')
  assert.equal(dirname(uri), `file://${join(cache, ID, 'pictures')}`)
  vault.keepOnly(['r1'])
  await vault.write('me', 'r1', 'lists')
  assert.equal(await vault.read('me', 'r1'), 'lists')
  // The last run's are gone, so the app did delete, and in its own folders.
  assert.deepEqual(all(), [join(ID, 'kept', file('r1')), join(ID, 'pictures', basename(uri)), 'kept/theirs', 'pictures/theirs'].sort())
  remove()
  vault.clear()
  assert.deepEqual(all(), ['kept/theirs', 'pictures/theirs'])
})

test('a Mac app that can\'t tell its own name leaves the shared cache alone', async () => {
  const { savePicture, vault, all } = app('nameless', MAC, null)
  const before = all()
  await assert.rejects(savePicture(new Uint8Array([1]), 'png'), /no bundle ID/)
  vault.keepOnly(['r1'])
  await vault.write('me', 'r1', 'lists')
  assert.equal(await vault.read('me', 'r1'), null)
  vault.clear()
  assert.deepEqual(all(), before)
})

test('the window\'s place is kept over a quit, in the app\'s own folder', () => {
  const { launch, all } = app('window', MAC)
  const before = all()
  assert.deepEqual(launch().readHad(), {})
  launch().keepHad({ at: 'fcwindow://work' })
  assert.deepEqual(all(), [...before, join(ID, 'window', 'place.json')].sort())
  assert.deepEqual(launch().readHad(), { at: 'fcwindow://work' })
})

test('a Mac app that can\'t tell its own name opens as a first launch does', () => {
  const { launch, all } = app('nameless-window', MAC, null)
  const before = all()
  launch().keepHad({ at: 'fcwindow://work' })
  assert.deepEqual(launch().readHad(), {})
  assert.deepEqual(all(), before)
})

test('a phone\'s cache is the app\'s own, and its folders are where they were', async () => {
  for (const [name, Platform] of Object.entries({ iphone: { OS: 'ios', isMacCatalyst: false }, android: { OS: 'android' } })) {
    const { cache, savePicture } = app(name, Platform)
    assert.equal(dirname((await savePicture(new Uint8Array([1]), 'png')).uri), `file://${join(cache, 'pictures')}`)
  }
})

test('no other file of the app\'s names one of the system\'s folders itself', () => {
  const src = resolve(import.meta.dirname, '../src')
  const named = readdirSync(src, { recursive: true }).filter(file => /\.tsx?$/.test(file) && /\bPaths\b/.test(readFileSync(join(src, file), 'utf8')))
  assert.deepEqual(named, ['cache-folder.ts'])
})
