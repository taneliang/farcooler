/// What a link an agent wrote may open, and what is said about where it goes
/// (ov-1952, ov-2154): the web's Prose and the app's (services/native,
/// src/prose.ts) read this one rule.
///
/// No imports: the app's Node tests load this file as it is.

/// A link's address, when it is one a page may open. The browser's URL parser
/// reads it before its scheme is checked, and a relative one has no base in a
/// transcript from a runner.
export function safeLink(href: string | null): URL | null {
  if (href === null) return null
  try {
    const url = new URL(href)
    return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url : null
  } catch {
    return null
  }
}

/// The host a link opens, when its words don't already say it (ov-1952,
/// reports/ov-1927 W-4): an agent's `[app.farcooler.com/approve](https://elsewhere…)`
/// shows one host and opens another. `text` is the link's words as plain text,
/// or null when they hold more than text. The host is the URL parser's, so an
/// internationalised name shows as its `xn--` form. Null when nothing needs
/// saying: the words are an address on that very host, or a mail link. Words with a non-ASCII letter always get the note: the parser
/// folds them to the same `xn--` host as the href, which would hide a lookalike.
export function hostNote(url: URL, text: string | null): string | null {
  if (url.protocol === 'mailto:') return null
  if (text !== null) {
    const words = text.trim()
    try {
      const claimed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(words) ? words : `https://${words}`)
      // Userinfo (`app.farcooler.com@evil.example`) puts a host first in the words that the link does not open.
      if (claimed.host === url.host && !claimed.username && !claimed.password && !words.includes('@') && !/\s/.test(words) && /^[\x00-\x7f]*$/.test(words)) return null
    } catch {
      // Not an address: the host is worth showing.
    }
  }
  return url.host
}

const unescaped = (text: string): string => {
  try {
    return decodeURI(text)
  } catch {
    return text
  }
}

/// Whether two destinations are one: markdown-it percent-encodes what it reads.
export const sameDestination = (a: string, b: string): boolean => unescaped(a) === unescaped(b)
