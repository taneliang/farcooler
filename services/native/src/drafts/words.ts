/// What a box says of a message restored after the app closed (ov-2209).

export const MAYBE_SENT = 'This may already have been sent. Check before you send it again.'

export const saysDropped = (names: readonly string[]): string =>
  `${names.length === 1 ? 'This file wasn’t kept' : 'These files weren’t kept'} when the app closed: ${names.join(', ')}. Attach ${names.length === 1 ? 'it' : 'them'} again.`
