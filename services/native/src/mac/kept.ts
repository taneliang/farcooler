/// What the Mac app's window had, around a close and a quit (ov-2263): the address it showed. An address and no words:
/// what was typed is drafts/'s, and the window's frame is the scene delegate's (mac-catalyst.js).
///
/// In the app's own cache folder (cache-folder.ts): the app isn't sandboxed, so its documents folder is the person's own
/// `~/Documents`, which macOS asks them about and every channel's app would share. A cleared cache costs one first launch.

import { type Directory, File } from 'expo-file-system'

import { cacheFolder } from '../cache-folder'

export interface Had { at?: string }

let had: Had | null = null
const folder = (): Directory => cacheFolder('window')
const file = (): File => new File(folder(), 'place.json')

export function readHad(): Had {
  if (had) return had
  try {
    const at = file()
    had = at.exists ? JSON.parse(at.textSync()) as Had : {}
  } catch { had = {} }
  return had
}

export function keepHad(now: Had): void {
  had = now
  // Not written is not kept: the next launch opens as a first one does.
  try {
    folder().create({ intermediates: true, idempotent: true })
    void file().write(JSON.stringify(had)).catch(() => {})
  } catch { /* as above */ }
}
