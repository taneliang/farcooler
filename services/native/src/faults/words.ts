/// What the Account screen says of each crash, error and failed screen (ov-2103).

import type { Item } from './log'

/// What `The … screen` calls each, by its route's name: its own title, quoted, or what it is when it has none.
const SCREENS: Record<string, string> = {
  Home: '“Home”', Plan: '“Plan”', Needs: '“Needs you”', Board: '“Board”', Landings: '“Landings”', Ticket: 'ticket', Device: '“This device”', Runner: 'runner', Account: '“Account”', Orchestrator: 'orchestrator',
}
const date = (at: number): string => new Date(at).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

export interface Said { title: string; happened: string; standing: string }

export function saysFault({ report, times, sent, at, sentAt, ticket, refused }: Item, when: (at: number) => string = date): Said {
  const { kind, screen = '', exception_name: name, signal } = report
  const what = kind === 'crash' ? 'The app crashed'
    : kind === 'error' ? 'Something in the app failed'
    : Object.hasOwn(SCREENS, screen) ? `The ${SCREENS[screen]} screen couldn’t be shown` : 'The app couldn’t be shown'
  const why = name || (signal === undefined ? '' : `signal ${signal}`)
  return {
    title: why ? `${what}: ${why}` : what,
    happened: times === 1 ? `Once, on ${when(at)}` : `${times} times, last on ${when(at)}`,
    standing: refused ? 'Your runner didn’t take it.'
      : sentAt === undefined ? 'Not sent yet. It goes to your runner when you next connect.'
      : `Sent to your runner on ${when(sentAt)}${ticket ? `, which filed it as ${ticket}` : ''}.${times > sent ? ' It has happened again since.' : ''}`,
  }
}

export const WHAT_IS_SENT = 'Your runner gets the kind of error, where in the app’s code it happened, and the app and system versions. It gets no messages, ticket titles or keys.'
