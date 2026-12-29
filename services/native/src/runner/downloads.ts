/// A thread's file over the DOM bridge (ov-2205), both halves: uploads.ts the
/// other way round. The hidden component reads the file from the runner
/// (`linkFile`) and says how long it is, and the native side then takes it as
/// base64 pieces (`linkFilePiece`), one at a time. The last lets go of it.

import type { RowFile } from '@farcooler/glacier-core/protocol/messages'
import { fromBase64, toBase64 } from './wire'
import { PIECE_BYTES } from './uploads'

/// Which file: `from`, `row` and `index` alone say it, and the runner finds it by them.
export interface Wanted { terminal: string; file: Pick<RowFile, 'from' | 'row' | 'index'> }
export interface Coming { download: number; size: number }
/// The piece of `download` that starts at `at`; null `at` forgets it.
export interface Take { download: number; at: number | null }

/// The native side's. One that stopped half way leaves nothing behind.
export async function readFile(terminal: string, { from, row, index }: RowFile, open: (wanted: Wanted) => Promise<Coming>, take: (take: Take) => Promise<string>): Promise<Uint8Array> {
  const { download, size } = await open({ terminal, file: { from, row, index } })
  const out = new Uint8Array(size)
  try {
    for (let at = 0; at < size;) {
      const piece = fromBase64(await take({ download, at }))
      if (!piece.length) throw new Error('closed')
      out.set(piece, at)
      at += piece.length
    }
  } catch (error) {
    void take({ download, at: null }).catch(() => {})
    throw error
  }
  return out
}

/// The component's: the files of one session on their way to the native side.
export class Downloads {
  private readonly held = new Map<number, Uint8Array>()
  private next = 1

  add(bytes: Uint8Array): Coming {
    const download = this.next++
    if (bytes.length) this.held.set(download, bytes)
    return { download, size: bytes.length }
  }

  take({ download, at }: Take): string {
    const bytes = this.held.get(download)
    if (at === null) this.held.delete(download)
    if (!bytes || at === null) return ''
    if (at + PIECE_BYTES >= bytes.length) this.held.delete(download)
    return toBase64(bytes.subarray(at, at + PIECE_BYTES))
  }

  /// How many files have pieces left to take.
  get waiting(): number {
    return this.held.size
  }
}
