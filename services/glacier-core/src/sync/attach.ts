/// What may wait beside a message (ov-1895). The limits are the runner's own
/// (`Transport.limits`), held to here so a file that can't go is refused as it
/// is attached, not when the message is sent. A refusal is a word; the core
/// has its sentence (crates/client glacier_thread.rs, `refused`).

import type { Attachable, Attachment, Limits } from '../protocol/transport'

/// The most images in one message, and the most files: the daemon's.
export const MOST = 10

/// What goes into the agent's box as an image. Any other file is put on the
/// runner, and the agent is given its path.
const IMAGES: readonly string[] = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

type Read = Omit<Attachment, 'id'>

/// Why the runner won't take a file of this kind and size at all, or null.
const barred = (image: boolean, size: number, limits: Limits | null): string | null =>
  limits && !(image ? limits.images : limits.files) ? 'runner_too_old' : limits && size > limits.each ? `${image ? 'image' : 'file'}_too_large` : null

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
    const why = barred(file.image, file.data.length, limits)
    if (why) refused ??= why
    else if (alike.length >= MOST) refused ??= `${word}s`
    else if (limits && total > limits.total) refused ??= `${word}s_too_large`
    else files.push({ ...file, id: ++id })
  }
  return { files, refused }
}

/// The files' bytes. One the browser can't read (a folder, or a file that has
/// gone) is left out and counted. One the runner won't take isn't read, since a
/// phone may not have the memory for it: `refused` is the first one's reason.
export async function readFiles(files: readonly Attachable[], limits: Limits | null): Promise<{ read: Read[]; unreadable: number; refused: string | null }> {
  const read: Read[] = []
  let unreadable = 0
  let refused: string | null = null
  for (const file of files) {
    const image = IMAGES.includes(file.type)
    const why = barred(image, file.size, limits)
    if (why) {
      refused ??= why
      continue
    }
    try {
      read.push({ name: file.name, mime: file.type, image, data: new Uint8Array(await file.arrayBuffer()) })
    } catch {
      unreadable++
    }
  }
  return { read, unreadable, refused }
}
