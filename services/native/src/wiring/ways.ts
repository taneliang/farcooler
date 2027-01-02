/// The ways out of what shows (ov-2366), from the model (glacier-core's select/navigation.ts, `WAYS`) to the buttons drawn.
/// A part that has to have one takes an `Out`, which only `outOf` makes, and that wants a drawing for each button the model
/// has on those screens. So neither a screen without its way out nor a way that nothing draws compiles.

import type { ReactNode } from 'react'

import { WAYS, type Screen, type Ways } from '@farcooler/glacier-core/select/navigation'

declare const made: unique symbol
/// The button that leads to `To`. Nothing is drawn where that is on show already.
export interface Out<To extends keyof Ways> { readonly [made]: To; readonly drawn: ReactNode }

/// The screens that have the chat on them, and the rest.
export type ChatScreen = Exclude<Screen, 'workspaces' | 'lists'>
export const hasChat = (screen: Screen): screen is ChatScreen => screen !== 'workspaces' && screen !== 'lists'

type Button<On extends Screen, To extends keyof Ways> = Exclude<(typeof WAYS)[On][To], 'here'>
export function outOf<On extends Screen, To extends keyof Ways>(on: On, to: To, draw: { readonly [B in Button<On, To>]: () => ReactNode }): Out<To> {
  const by: Ways[To] = WAYS[on][to]
  return { drawn: by === 'here' ? null : draw[by as Button<On, To>]() } as Out<To>
}
