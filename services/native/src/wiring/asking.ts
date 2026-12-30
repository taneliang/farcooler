/// The message that Ask starts with a ticket's key (ov-2243).
///
/// No React Native here: the Node tests run this.

/// Whether a message is about that ticket already.
export const startsWith = (text: string, key: string): boolean => text === key || text.startsWith(`${key} `)

/// `text` starting with `key`, once, in place of `was`: the key that Ask itself put there before, if it is still there.
/// Every other word is the person's, and stays.
export function asking(text: string, key: string, was?: string): string {
  const own = [key, was].find(each => each && startsWith(text, each))
  return `${key} ${own ? text.slice(own.length + 1) : text}`
}
