/// Words that wrap without leaving their last one alone on a line (ov-2233): it is held to the one before by a space that
/// doesn't break. Where either is long both stay free, or the pair could be cut in two on a narrow line. iOS is asked for
/// the same in all it wraps (text.ios.tsx). The web client's words are its stylesheets'.

const NBSP = '\u00a0'
/// How long each of the two may be, in characters. Two words alone stay free: apart, each is on a line of its own either way.
const PAIR = /(\s)(\S{1,14}) (\S{1,14})$/

export const together = (words: string): string => words.replace(PAIR, `$1$2${NBSP}$3`)
