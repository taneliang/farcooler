/// The files a thread draws (ov-1895): what an agent sent and the images on a
/// message, asked of the runner by their row and place (`Transport.file`).
///
/// A picture is asked for once, however many rows draw it, and kept, so a row
/// scrolled away and back draws at once and at its own size. At most three are
/// on their way, since they share the one connection the thread follows on,
/// and one that nobody draws any more when its turn comes isn't asked for.

import type { RowFile } from '../protocol/messages'
import type { Transport } from '../protocol/transport'

const AT_ONCE = 3
/// What is kept: the oldest go first. A row on screen holds its own.
const KEEP_BYTES = 64 * 1024 * 1024
/// The types drawn: the runner's own list, held to again here.
const DRAWN: readonly string[] = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/// Its bytes, and its own size once it has been drawn: what holds its place
/// next time (select/hooks.ts gives screens the same shape).
export interface Picture<B = Blob> {
  readonly blob: B
  size?: { width: number; height: number }
}

/// What a file's bytes are kept as: a browser's Blob, or in the app, whose
/// JavaScript makes no Blob of bytes, a file the system draws from (ov-2205).
export interface Keeper<B> {
  /// `type` is one of DRAWN, or an octet stream's. May throw: the file then can't be read.
  of(bytes: Uint8Array, type: string): B | Promise<B>
  /// Nothing here keeps it any more.
  drop?(kept: B): void
}

interface Going<B> {
  wanted: number
  picture: Promise<Picture<B>>
}

export class Files<B extends { readonly size: number } = Blob> {
  private readonly kept = new Map<string, Picture<B>>()
  private readonly going = new Map<string, Going<B>>()
  private readonly waiting: (() => void)[] = []
  private running = 0
  private over = false

  constructor(private readonly transport: Transport, private readonly keeper: Keeper<B> = BLOBS as unknown as Keeper<B>) {}

  private key = (terminal: string, file: RowFile): string => JSON.stringify([terminal, file.from, file.row, file.index])

  /// The picture, if it is here already.
  held(terminal: string, file: RowFile): Picture<B> | null {
    return this.kept.get(this.key(terminal, file)) ?? null
  }

  /// The picture, fetched unless it is here or on its way. `gone` aborts when
  /// the row that draws it has gone.
  picture(terminal: string, file: RowFile, gone: AbortSignal): Promise<Picture<B>> {
    const key = this.key(terminal, file)
    const held = this.kept.get(key)
    if (held) return Promise.resolve(held)
    let going = this.going.get(key)
    if (!going) {
      const mine: Going<B> = { wanted: 1, picture: Promise.resolve(null as never) }
      mine.picture = this.turn(async () => {
        if (!mine.wanted) throw new Error('gone')
        const picture: Picture<B> = { blob: await this.keeper.of(await this.ask(terminal, file), DRAWN.includes(file.mime) ? file.mime : OCTETS) }
        this.keep(key, picture)
        return picture
      }).finally(() => this.going.delete(key))
      this.going.set(key, (going = mine))
    } else going.wanted++
    const mine = going
    gone.addEventListener('abort', () => { mine.wanted-- }, { once: true })
    return mine.picture
  }

  /// A file to save: an octet stream, so it can never open as a page of ours.
  /// Nothing keeps it.
  download(terminal: string, file: RowFile): Promise<B> {
    return this.turn(async () => this.keeper.of(await this.ask(terminal, file), OCTETS))
  }

  /// A picture's bytes turned out not to be one: ask again next time.
  forget(terminal: string, file: RowFile): void {
    this.let(this.key(terminal, file))
  }

  dispose(): void {
    this.over = true
    for (const key of [...this.kept.keys()]) this.let(key)
  }

  private let(key: string): void {
    const held = this.kept.get(key)
    this.kept.delete(key)
    if (held) this.keeper.drop?.(held.blob)
  }

  private ask(terminal: string, file: RowFile): Promise<Uint8Array> {
    return this.transport.file?.(terminal, file) ?? Promise.reject(new Error('unsupported'))
  }

  private keep(key: string, picture: Picture<B>): void {
    // It came after the page went.
    if (this.over) return this.keeper.drop?.(picture.blob)
    this.kept.set(key, picture)
    let bytes = 0
    for (const { blob } of this.kept.values()) bytes += blob.size
    for (const [old, { blob }] of this.kept) {
      if (bytes <= KEEP_BYTES || old === key) break
      this.let(old)
      bytes -= blob.size
    }
  }

  private async turn<T>(work: () => Promise<T>): Promise<T> {
    while (this.running >= AT_ONCE) await new Promise<void>(go => this.waiting.push(go))
    this.running++
    try {
      return await work()
    } finally {
      this.running--
      this.waiting.shift()?.()
    }
  }
}

const OCTETS = 'application/octet-stream'
const BLOBS: Keeper<Blob> = Object.freeze({ of: (bytes: Uint8Array, type: string) => new Blob([bytes as BlobPart], { type }) })
