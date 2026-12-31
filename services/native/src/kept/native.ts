/// The kept lists' vault on a phone (vault.ts): a folder in the app's cache (cache-folder.ts),
/// expo-crypto's AES-GCM, which is CryptoKit's and Android's own, and the key
/// in the Keychain through expo-secure-store. Written on an iPhone, an iPad and a Mac only (wiring/kept.ts).

import { aesDecryptAsync, aesEncryptAsync, AESEncryptionKey, AESSealedData } from 'expo-crypto'
import { type Directory, File } from 'expo-file-system'
import * as SecureStore from 'expo-secure-store'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'

import { cacheFolder } from '../cache-folder'
import { Vault } from './vault'

/// Readable only while the iPhone is unlocked, and never carried to another one.
const OPTIONS: SecureStore.SecureStoreOptions = { keychainService: 'fc.kept', keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
const KEY = 'fc.kept-key'

const folder = (): Directory => cacheFolder('kept')

export const vault = new Vault({
  name: runner => bytesToHex(sha256(utf8ToBytes(runner))),
  key: {
    get: () => SecureStore.getItem(KEY, OPTIONS) || null,
    set: key => SecureStore.setItem(KEY, key, OPTIONS),
  },
  files: {
    async read(name) {
      const file = new File(folder(), name)
      return file.exists ? await file.bytes() : null
    },
    async write(name, bytes) {
      folder().create({ intermediates: true, idempotent: true })
      // Whole or not at all: a file cut short doesn't open, and is written again.
      await new File(folder(), name).write(bytes)
    },
    remove(name) {
      const file = new File(folder(), name)
      if (file.exists) file.delete()
    },
    list() {
      const at = folder()
      return at.exists ? at.list().map(each => each.name) : []
    },
  },
  cipher: {
    newKey: async () => await (await AESEncryptionKey.generate()).encoded('base64'),
    async seal(key, text, bound) {
      const sealed = await aesEncryptAsync(utf8ToBytes(text), await AESEncryptionKey.import(key, 'base64'), { additionalData: utf8ToBytes(bound) })
      return await sealed.combined()
    },
    async open(key, sealed, bound) {
      const bytes = await aesDecryptAsync(AESSealedData.fromCombined(sealed), await AESEncryptionKey.import(key, 'base64'), { additionalData: utf8ToBytes(bound) })
      return new TextDecoder().decode(bytes)
    },
  },
})
