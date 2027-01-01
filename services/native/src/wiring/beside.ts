/// The chat's own column shown or hidden (ov-2273), by its button and by ⇧⌘J alike.

import { keysHere } from '../screens/keys-here'
import { CHAT_BOX } from './key-actions'
import type { Wired } from './stack'

/// Hidden, the chat is off the window even if it was used last, and its box gives up the keys.
export function showBeside({ frame, place }: { frame: Pick<Wired['frame'], 'onBeside'>; place: Pick<Wired['place'], 'used'> }, on: boolean): void {
  if (!on) {
    place.used(false)
    keysHere.boxes.get(CHAT_BOX)?.blur()
  }
  frame.onBeside(on)
}
