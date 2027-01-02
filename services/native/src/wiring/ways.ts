/// The ways out of what shows (ov-2366), from the model (glacier-core's select/navigation.ts, `WAYS`) to the buttons drawn.
/// A part that has to have one takes an `Out`, which only `outOf` makes, and that wants a drawing for each button the model
/// has on those screens. So neither a screen without its way out nor a way that nothing draws compiles.

import type { ReactNode } from 'react'

import { WAYS, type Screen, type Ways } from '@farcooler/glacier-core/select/navigation'

declare const made: unique symbol
/// The button that leads to `To`. Nothing is drawn where that is on show already. `Drawn` is what the button is to whoever draws it:
/// the system's header takes options, and no element.
export interface Out<To extends keyof Ways, Drawn = ReactNode> { readonly [made]: To; readonly drawn: Drawn | null }

/// The screens that have the chat on them, and the rest.
export type ChatScreen = Exclude<Screen, 'workspaces' | 'lists' | 'item'>
export const hasChat = (screen: Screen): screen is ChatScreen => screen !== 'workspaces' && screen !== 'lists' && screen !== 'item'

// What is drawn for each (ov-2370). Nothing that is drawn puts the model's parts together for itself: it asks these.

/// Where Workspaces and the chat are (front.tsx): `up`, over the work; at its `side`; or `down`, out of sight.
const FRONT = { workspaces: 'up', both: 'up', chat: 'up', full: 'up', over: 'up', lists: 'down', item: 'down', beside: 'side', itemBeside: 'side' } as const satisfies Record<Screen, string>
/// They are over the work, which is then out of sight.
export const isUp = (screen: Screen): boolean => FRONT[screen] === 'up'
/// The chat has its own column beside the work.
export const isAside = (screen: Screen): boolean => FRONT[screen] === 'side'
/// The system's own ways to hide Workspaces and bring it back are there (split-front.tsx): only where it is beside the chat or the chat was
/// given its room. Over the lists the chat hides it too, but there they would drop the chat from over them.
export const hidesSpaces = (screen: Screen): boolean => screen === 'both' || screen === 'full'
/// Which of the two are drawn. Workspaces with no workspace open has the other column beside it where there are two, which says so.
export const frontOf = (screen: Screen, columns: 1 | 2): 'both' | 'list' | 'chat' =>
  screen === 'both' || (screen === 'workspaces' && columns === 2) ? 'both' : screen === 'workspaces' ? 'list' : 'chat'

type Button<On extends Screen, To extends keyof Ways> = Exclude<(typeof WAYS)[On][To], 'here'>
export function outOf<On extends Screen, To extends keyof Ways, Drawn = ReactNode>(on: On, to: To, draw: { readonly [B in Button<On, To>]: () => Drawn }): Out<To, Drawn> {
  const by: Ways[To] = WAYS[on][to]
  return { drawn: by === 'here' ? null : draw[by as Button<On, To>]() } as Out<To, Drawn>
}
