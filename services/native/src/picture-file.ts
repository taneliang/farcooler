/// The app's own pictures on the phone (ov-2205): a folder in its cache, which no backup takes and the system may clear.
/// No other app reads it on a phone; on a Mac any program the person runs can (cache-folder.ts). What the last run left
/// there goes as the first of this one's is written. picture-file.web.ts is the web export's.

import { type Directory, File } from 'expo-file-system'

import { cacheFolder } from './cache-folder'
import type { Save } from './local-picture'

let folder: Directory | null = null
let next = 0

function ours(): Directory {
  if (folder?.exists) return folder
  const made = cacheFolder('pictures')
  try { if (!folder && made.exists) made.delete() } catch { /* The system clears its cache. */ }
  made.create({ intermediates: true, idempotent: true })
  return (folder = made)
}

export const savePicture: Save = async (bytes, kind) => {
  // By a number of ours and the kind its bytes are: nothing of its name, which an agent gave it. The time is there since a
  // picture the system has drawn is remembered by its address, over a restart too.
  const file = new File(ours(), `${Date.now()}-${++next}.${kind}`)
  const remove = (): void => { try { file.delete() } catch { /* The system clears its cache. */ } }
  try {
    await file.write(bytes)
  } catch (error) {
    remove()
    throw error
  }
  return { uri: file.uri, remove }
}
