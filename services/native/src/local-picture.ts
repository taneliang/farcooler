/// A picture as the app keeps it (ov-2205). A phone's JavaScript has no Blob
/// of bytes, so what is drawn is a file of ours that the system reads: it is
/// then decoded at the size it is drawn at, and no picture is a string in
/// memory. Its address is made here, never from what a message says.
///
/// The bytes are an agent's, or came from anywhere, so only the runner's four
/// kinds, told by their own first bytes and no larger than a phone can decode,
/// become a file at all.
///
/// Only type imports: the Node tests load this file as it is.

import type { Keeper } from '@farcooler/glacier-core/sync/files'

export interface Look { kind: 'png' | 'jpg' | 'gif' | 'webp'; width: number; height: number }

/// More than any phone's camera takes, and any screenshot. A small file can claim far more, which would end the app as it is decoded.
const MOST_PIXELS = 64_000_000

/// What the picture is and its size as it is drawn, by its first bytes. Null for anything else.
export function lookOf(bytes: Uint8Array): Look | null {
  const at = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    const look = png(at) ?? gif(at) ?? webp(at) ?? jpeg(at)
    return look && look.width > 0 && look.height > 0 && look.width * look.height <= MOST_PIXELS ? look : null
  } catch {
    // It ended before it said.
    return null
  }
}

const says = (at: DataView, from: number, text: string): boolean => {
  for (let i = 0; i < text.length; i++) if (at.getUint8(from + i) !== text.charCodeAt(i)) return false
  return true
}

const png = (at: DataView): Look | null =>
  at.getUint8(0) === 0x89 && says(at, 1, 'PNG\r\n\x1a\n') && says(at, 12, 'IHDR') ? { kind: 'png', width: at.getUint32(16), height: at.getUint32(20) } : null

const gif = (at: DataView): Look | null =>
  says(at, 0, 'GIF87a') || says(at, 0, 'GIF89a') ? { kind: 'gif', width: at.getUint16(6, true), height: at.getUint16(8, true) } : null

function webp(at: DataView): Look | null {
  if (!says(at, 0, 'RIFF') || !says(at, 8, 'WEBP')) return null
  const three = (from: number): number => at.getUint16(from, true) + (at.getUint8(from + 2) << 16)
  if (says(at, 12, 'VP8X')) return { kind: 'webp', width: 1 + three(24), height: 1 + three(27) }
  if (says(at, 12, 'VP8L')) {
    const bits = at.getUint32(21, true)
    return { kind: 'webp', width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) }
  }
  return says(at, 12, 'VP8 ') ? { kind: 'webp', width: at.getUint16(26, true) & 0x3fff, height: at.getUint16(28, true) & 0x3fff } : null
}

function jpeg(at: DataView): Look | null {
  if (at.getUint16(0) !== 0xffd8) return null
  let onSide = false
  for (let from = 2; ;) {
    if (at.getUint8(from) !== 0xff) return null
    const mark = at.getUint8(from + 1)
    // A mark may have more of its first byte before it.
    if (mark === 0xff) { from++; continue }
    // Its frame: every kind of one, among which are three marks that aren't.
    if (mark >= 0xc0 && mark <= 0xcf && mark !== 0xc4 && mark !== 0xc8 && mark !== 0xcc) {
      const height = at.getUint16(from + 5), width = at.getUint16(from + 7)
      return { kind: 'jpg', ...(onSide ? { width: height, height: width } : { width, height }) }
    }
    if (mark === 0xe1 && says(at, from + 4, 'Exif\0\0')) onSide = turned(at, from + 10)
    from += 2 + at.getUint16(from + 2)
  }
}

/// Whether a camera's note says that the picture is drawn on its side, as a phone's are when it is held upright.
function turned(at: DataView, from: number): boolean {
  try {
    const little = says(at, from, 'II')
    const first = from + at.getUint32(from + 4, little)
    for (let i = 0; i < at.getUint16(first, little); i++) {
      const entry = first + 2 + i * 12
      if (at.getUint16(entry, little) === 0x0112) return at.getUint16(entry + 8, little) >= 5
    }
  } catch { /* A note that is cut short says nothing. */ }
  return false
}

/// One picture's file. It goes once nothing keeps it and nothing draws it, so one that is open stays while others push it out.
export class LocalPicture {
  private holders = 0
  private dropped = false
  private gone = false

  constructor(readonly uri: string, readonly size: number, readonly look: Look, private readonly remove: () => void) {}

  /// Keeps the file until the returned function is called. Null when it has gone already.
  hold(): (() => void) | null {
    if (this.gone) return null
    this.holders++
    let held = true
    return () => {
      if (!held) return
      held = false
      this.holders--
      this.settle()
    }
  }

  drop(): void {
    this.dropped = true
    this.settle()
  }

  private settle(): void {
    if (!this.dropped || this.holders || this.gone) return
    this.gone = true
    this.remove()
  }
}

/// Puts bytes where the system can draw them from (picture-file.ts).
export type Save = (bytes: Uint8Array, kind: Look['kind']) => Promise<{ uri: string; remove(): void }>

export async function localPicture(bytes: Uint8Array, save: Save): Promise<LocalPicture> {
  const look = lookOf(bytes)
  if (!look) throw new Error('not a picture')
  const { uri, remove } = await save(bytes, look.kind)
  return new LocalPicture(uri, bytes.length, look, remove)
}

/// What the threads' pictures are kept as (glacier-core's sync/files.ts).
export const pictureKeeper = (save: Save): Keeper<LocalPicture> => ({ of: bytes => localPicture(bytes, save), drop: picture => picture.drop() })
