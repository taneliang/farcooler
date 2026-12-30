/// What a box says of a message restored after the app closed (ov-2209).

export const MAYBE_SENT = 'This may already have been sent. Check before you send it again.'

/// `unsure`: the message may have arrived, files and all, so attaching them again is only for one that didn't.
export const saysDropped = (names: readonly string[], unsure: boolean): string => {
  const one = names.length === 1
  const again = unsure ? `If the message didn’t arrive, attach ${one ? 'it' : 'them'} again.` : `Attach ${one ? 'it' : 'them'} again.`
  return `${one ? 'This file wasn’t kept' : 'These files weren’t kept'} when the app closed: ${names.join(', ')}. ${again}`
}
