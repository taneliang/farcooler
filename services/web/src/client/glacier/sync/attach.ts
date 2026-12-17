/// What may wait beside a message (ov-1895). The limits are the runner's own
/// (`Transport.limits`), held to here so a file that can't go is refused as it
/// is attached, not when the message is sent. A refusal is a word; the core
/// has its sentence (crates/client glacier_thread.rs, `refused`).

import type { Attachment, Limits } from '../protocol/transport'

/// The most images in one message, and the most files: the daemon's.
export const MOST = 10

/// What goes into the agent's box as an image. Any other file is put on the
/// runner, and the agent is given its path.
const IMAGES: readonly string[] = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

type Read = Omit<Attachment, 'id'>

/// `incoming` added to `held`, in order, keeping each that fits, and the
/// first reason one didn't.
export function admit(held: readonly Attachment[], incoming: readonly Read[], limits: Limits | null): { files: readonly Attachment[]; refused: string | null } {
  const files = [...held]
  let refused: string | null = null
  let id = held.reduce((most, file) => Math.max(most, file.id), 0)
  for (const file of incoming) {
    const word = file.image ? 'image' : 'file'
    const alike = files.filter(other => other.image === file.image)
    const total = alike.reduce((sum, other) => sum + other.data.length, file.data.length)
    if (limits && !(file.image ? limits.images : limits.files)) refused ??= 'runner_too_old'
    else if (limits && file.data.length > limits.each) refused ??= `${word}_too_large`
    else if (alike.length >= MOST) refused ??= `${word}s`
    else if (limits && total > limits.total) refused ??= `${word}s_too_large`
    else files.push({ ...file, id: ++id })
  }
  return { files, refused }
}

/// The files' bytes. One the browser can't read (a folder, or a file that has
/// gone) is left out and counted.
export async function readFiles(files: readonly File[]): Promise<{ read: Read[]; unreadable: number }> {
  const read: Read[] = []
  let unreadable = 0
  for (const file of files) {
    try {
      read.push({ name: file.name, mime: file.type, image: IMAGES.includes(file.type), data: new Uint8Array(await file.arrayBuffer()) })
    } catch {
      unreadable++
    }
  }
  return { read, unreadable }
}
