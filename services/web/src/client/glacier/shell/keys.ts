/// The keyboard map is glacier-core's (select/keys.ts, ov-2262), which the app reads too. What is the web's alone is
/// here: where in the document a key press came from.

import type { Context } from '@farcooler/glacier-core/select/keys'

export { chord, CHORDS, G_WINDOW_MS, GO_KEYS, Keymap, type Context, type Do, type Press } from '@farcooler/glacier-core/select/keys'

/// Where a key press came from: a text field, a terminal, or the page.
export function contextOf(target: EventTarget | null): Context {
  const node = target instanceof Element ? target : null
  if (!node) return 'page'
  if (node.closest('.xterm')) return 'terminal'
  if (node.closest(['input', 'textarea', 'select', '[contenteditable=""]', '[contenteditable="true"]'].join(','))) return 'field'
  return 'page'
}
