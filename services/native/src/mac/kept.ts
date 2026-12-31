/// What the Mac app's window had, around a close and a quit (ov-2263): the address it showed. An address and no words:
/// what was typed is drafts/'s, and the window's frame is the scene delegate's (mac-catalyst.js).

import { File, Paths } from 'expo-file-system'

export interface Had { at?: string }

let had: Had | null = null
const file = (): File => new File(Paths.document, 'mac-window.json')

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
  try { void file().write(JSON.stringify(had)).catch(() => {}) } catch { /* as above */ }
}
