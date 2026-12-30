/// What a box says of a message restored after the app closed (ov-2209).

import type { Outgoing } from '@farcooler/glacier-core/store/store'

/// `unsure`: the message may have arrived, files and all, so attaching them again is only for one that didn't.
export const saysDropped = (names: readonly string[], unsure: boolean): string => {
  const one = names.length === 1
  const again = unsure ? `If the message didn’t arrive, attach ${one ? 'it' : 'them'} again.` : `Attach ${one ? 'it' : 'them'} again.`
  return `${one ? 'This file wasn’t kept' : 'These files weren’t kept'} when the app closed: ${names.join(', ')}. ${again}`
}

/// Under a message in the thread (ov-2236), in the systems' own words for it.
export const SENDING = 'Sending'
export const DELIVERED = 'Delivered'
/// Takes one that failed back into the box.
export const EDIT = 'Edit'
/// Lets go of one that may have arrived, once asked.
export const REMOVE = 'Remove'
export const ASK_REMOVE = { title: 'Remove This Message?', text: 'Check that it was sent first. If it wasn’t, its words are lost.', yes: 'Remove', no: 'Cancel' }
export const ASK_AGAIN = { title: 'Send It Again?', yes: 'Send Again', no: 'Cancel' }

/// A message that failed: whether it surely did, why, by the runner's word for it, and what a tap does.
export function saysOutgoing({ text, why = '', unsure, dropped }: Pick<Outgoing, 'text' | 'why' | 'unsure' | 'dropped'>, refused: Readonly<Record<string, string>> = {}): { state: string; why: string | null; hint: string } {
  // A command's refusal is worded apart, as in glacier-core's `refusedOf`.
  const said = unsure ? null : (text.trimStart().startsWith('/') && refused[`${why}:command`]) || refused[why] || null
  return { state: unsure ? 'May Not Be Delivered' : 'Not Delivered', why: said, hint: dropped?.length ? 'Tap to put it back in the box.' : 'Tap to try again.' }
}
