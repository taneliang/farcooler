/// A message's files over the DOM bridge (ov-2112), both halves. JSON carries
/// no bytes, and one string of a whole message's files could be 67 MB, so each
/// file goes as base64 pieces (`linkPiece`), one at a time, and then the
/// message itself (`linkSend`) with the files' names. The hidden component
/// puts the bytes back and sends the message as the web does.

import type { Attachment, Write } from '@farcooler/glacier-core/protocol/transport'
import { fromBase64, toBase64 } from './wire'

type Say = Extract<Write, { action: 'say' }>

/// One piece of file number `file` of `upload`; null `data` forgets the upload.
export interface Piece { upload: number; file: number; data: string | null }
/// The message its pieces go with: its files have all but their bytes.
export interface Send { upload: number; write: Omit<Say, 'files'> & { files: readonly Omit<Attachment, 'data'>[] } }

export const PIECE_BYTES = 384 * 1024

/// The native side's: `write` and its files, by `piece` and then `send`. A message that didn't go leaves no pieces behind.
export async function sendWithFiles(upload: number, write: Say, piece: (piece: Piece) => Promise<unknown>, send: (send: Send) => Promise<unknown>): Promise<void> {
  const files = write.files ?? []
  try {
    for (const [file, { data }] of files.entries()) {
      for (let at = 0; at < data.length; at += PIECE_BYTES) await piece({ upload, file, data: toBase64(data.subarray(at, at + PIECE_BYTES)) })
    }
    await send({ upload, write: { ...write, files: files.map(({ data: _, ...named }) => named) } })
  } catch (error) {
    void piece({ upload, file: 0, data: null }).catch(() => {})
    throw error
  }
}

/// The component's: the pieces of one session's messages, until each is sent.
export class Uploads {
  private readonly held = new Map<number, Uint8Array[][]>()

  add({ upload, file, data }: Piece): void {
    if (data === null) return void this.held.delete(upload)
    const files = this.held.get(upload) ?? []
    this.held.set(upload, files)
    ;(files[file] ??= []).push(fromBase64(data))
  }

  /// The message with its files' bytes, which are let go of here.
  take({ upload, write }: Send): Say {
    const files = this.held.get(upload) ?? []
    this.held.delete(upload)
    return { ...write, files: write.files.map((named, i) => ({ ...named, data: joined(files[i] ?? []) })) }
  }

  /// How many messages have pieces waiting.
  get waiting(): number {
    return this.held.size
  }
}

function joined(pieces: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0))
  let at = 0
  for (const piece of pieces) {
    out.set(piece, at)
    at += piece.length
  }
  return out
}
