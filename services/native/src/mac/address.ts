/// The app's own addresses for what the Mac's window shows (ov-2263): it writes down the one it shows, to come back to it
/// after a close or a quit. links.ts reads them.
///
/// No React Native here: the Node tests run this.

import { follow, levelOf, openIn, pageOf, tapStrip, type Link, type Look, type Nav, type Open, type Space, type Thing } from '@farcooler/glacier-core/select/navigation'

export const WINDOW = 'fcwindow://'

const address = (path: string, workspace: string, more: Record<string, string | null | undefined> = {}): string => {
  const asked = Object.entries({ ...more, workspace }).flatMap(([name, value]) => value ? [`${name}=${encodeURIComponent(value)}`] : [])
  return `${WINDOW}${path}?${asked.join('&')}`
}

/// The row that is open, and by that its list (glacier-core's `placeOf`): a question, a landing or an agent on Needs
/// you, Landings or Home shows a ticket's page, and the ticket's own address would open it on the Board.
function openAddress(workspace: string, open: Open): string | null {
  const { item } = open, page = pageOf(open)
  if (item.kind === 'check') return null
  if (page.kind !== 'ticket') return 'id' in page ? address(`${page.kind}/${encodeURIComponent(page.id)}`, workspace) : address(page.kind, workspace)
  const row = item.kind !== 'ticket' && 'id' in item ? item : null
  return address(`ticket/${encodeURIComponent(page.id)}`, workspace, {
    tab: page.part, agent: page.agent, from: row?.kind, row: row?.id,
    // An engine step's row is an agent's with no terminal (ov-2237), and stays so.
    noagent: row?.kind === 'agent' && page.agent === null ? '1' : null,
  })
}

/// The list showing, or behind the chat, with what the person has open in it. A question that opened itself (two columns)
/// is the list alone, as is what has gone from it.
function workAddress(nav: Nav, workspace: string, space: Space): string {
  const open = openIn(nav, space.place)
  return (open?.chosen && !open.gone ? openAddress(workspace, open) : null) ?? address(space.place, workspace)
}

/// What `nav` shows, or null where it shows no workspace. A chat says what is behind it, and whether it is over that.
export function addressShowing(nav: Nav): string | null {
  if (nav.at === null) return null
  const space = nav.spaces[nav.at]
  if (!space) return null
  const over = levelOf(nav) !== 'chat' && space.over
  if (levelOf(nav) !== 'chat' && !over) return workAddress(nav, nav.at, space)
  const behind = workAddress(nav, nav.at, space)
  // A chat with nothing behind it, as the app first opens.
  if (!over && behind === address('needs', nav.at)) return address('orchestrator', nav.at)
  return address('orchestrator', nav.at, { behind, over: over ? '1' : null })
}

/// Follow a link: first to what was behind it, where the address of a chat says.
export function arrive(nav: Nav, { behind, over, ...link }: Kept): Nav {
  const under = behind ? follow(nav, behind) : nav
  return over ? tapStrip(under) : follow(under, link)
}

/// A link as a kept address gives it.
export interface Kept extends Link { readonly behind?: Link; readonly over?: boolean }
