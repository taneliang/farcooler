/// The account's runners this browser doesn't open yet, and the one command
/// that lets it in (ov-1490, ov-1907).
///
/// The command carries this browser's own offer (crates/ceremony `JoinCode`),
/// so nobody between the page and the terminal can put another key in it. The
/// relay gives only a ticket. The runner's sealed answer is opened like any
/// other reply, and nothing is kept before the person matches its code.

import { anyHeardToday } from './doors'
import type { Invitation } from './invitations'
import { say } from './say'

export interface Unenrolled {
  name: string
  lastSeenAt: number | null
  /// Where `farcooler runner connect` was run from (ov-1612), when it was.
  connectedFrom?: string | null
  /// The relay's grant key, and a grant this browser holds and can't dial.
  grantKey?: string | null
  grantId?: string | null
}

export interface JoinDeps {
  /// `POST /api/relay/<route>`.
  call: (route: string, body: unknown) => Promise<{ status: number; body: any }>
  /// crates/web `joinCommand`.
  command: (offer: string, ticket: string, team: string) => string
}

/// The command for the offer `offer`, with a ticket the relay made for its
/// ceremony, or null when the relay can't say.
export async function joinCommandFor(deps: JoinDeps, offer: string): Promise<string | null> {
  const ceremony = (JSON.parse(offer) as { ceremony: string }).ceremony
  const answer = await deps.call('join/ticket', { ceremony }).catch(() => null)
  const { ticket, team } = answer?.status === 200 ? (answer.body ?? {}) : ({} as Record<string, unknown>)
  if (typeof ticket !== 'string' || typeof team !== 'string') return null
  return deps.command(offer, ticket, team)
}

export interface ListDeps {
  call: (route: string, body: unknown) => Promise<{ status: number; body: any }>
  /// crates/web `unenrolledRunners`.
  unenrolled: (teams: string, account: string, grants: string) => string
}

/// The account's runners this browser holds no usable grant for, from every
/// team it is in. Null when the directory couldn't be read: the page then says
/// so, rather than showing none.
export async function unenrolledRunners(deps: ListDeps, account: string, grants: unknown): Promise<Unenrolled[] | null> {
  const me = await deps.call('directory/me', {}).catch(() => null)
  if (me?.status !== 200 || !Array.isArray(me.body?.teams)) return null
  const lists: unknown[] = []
  for (const team of me.body.teams as { id: string; role: string }[]) {
    if (team.role === 'billing') continue
    const answer = await deps.call('directory/teams/runners', { team: team.id }).catch(() => null)
    if (answer?.status !== 200) return null
    lists.push(answer.body)
  }
  return JSON.parse(deps.unenrolled(JSON.stringify(lists), account, JSON.stringify(grants ?? []))) as Unenrolled[]
}

/// A button as the design system draws it.
export function uiButton(label: string, variant: 'primary' | 'secondary' | 'ghost', onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'ui-button'
  button.dataset.ui = ''
  if (variant !== 'secondary') button.dataset.variant = variant
  button.textContent = label
  button.onclick = onClick
  return button
}

/// Draw the not-yet-set-up list, each runner with its button: Set Up in the
/// lists beside another screen, Open in This Browser on the runners screen,
/// where the first is the filled one if any was heard from today. Either opens
/// that runner's own screen.
export function drawUnenrolled(list: HTMLElement, runners: Unenrolled[], open: ((runner: Unenrolled) => void) | null, now: number, here = false): void {
  const lead = here && anyHeardToday(runners, now)
  list.replaceChildren(
    ...runners.map((runner, index) => {
      const item = document.createElement('li')
      const name = document.createElement('strong')
      name.textContent = runner.name
      const heard = document.createElement('span')
      heard.textContent = say({ say: 'last_heard', at: runner.lastSeenAt, now })
      item.append(name, heard)
      if (runner.connectedFrom) {
        // A connect the person doesn't recognize is theirs to remove, from
        // Account; this says where it came from so they can tell.
        const from = document.createElement('span')
        from.textContent = say({ say: 'connected_from', place: runner.connectedFrom })
        item.append(from)
      }
      if (open) {
        const label = here ? say({ say: 'open_here' }) : say({ say: 'set_up' })
        const button = uiButton(label, lead && index === 0 ? 'primary' : 'secondary', () => open(runner))
        button.setAttribute('aria-label', here ? say({ say: 'open_here_runner', name: runner.name }) : say({ say: 'set_up_runner', name: runner.name }))
        item.append(button)
      }
      return item
    }),
  )
}

/// Draw the invitations (ov-1588), each with the way in and a Decline button.
/// An invitation grants nothing, so it is never drawn as a runner this person
/// can open.
export function drawInvitations(list: HTMLElement, invitations: Invitation[], open: (invitation: Invitation) => void, decline: (invitation: Invitation) => void): void {
  list.replaceChildren(
    ...invitations.map(invitation => {
      const item = document.createElement('li')
      const words = document.createElement('span')
      words.textContent = say({ say: 'invitation', by: invitation.invitedBy, name: invitation.name, level: invitation.level })
      const way = uiButton(say({ say: 'open_here' }), 'secondary', () => open(invitation))
      way.setAttribute('aria-label', say({ say: 'open_here_runner', name: invitation.name }))
      const no = uiButton(say({ say: 'decline' }), 'ghost', () => decline(invitation))
      no.setAttribute('aria-label', say({ say: 'decline_runner', name: invitation.name }))
      item.append(words, way, no)
      return item
    }),
  )
}
