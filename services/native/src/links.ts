/// Which link opens what (docs/app-navigation.md, "A link"). `checks` are the test setup's screens (test-setup/), which
/// only a test build has: in a normal build a link to one (`device?run=1`) opens nothing, and the app stays where it is
/// (ov-2044). On the web export a link is the page's own address, with the same path after its host.

import type { Part, Thing } from '@farcooler/glacier-core/select/navigation'
import type { Kept } from './mac/address'

const LISTS = ['needs', 'board', 'landings', 'home'] as const
const PAGES = ['plan', 'runner', 'account'] as const
const PARTS: readonly Part[] = ['activity', 'terminal', 'brief', 'changes', 'files']
/// The rows that show a ticket's page from a list that is not the Board.
const ROWS = ['need', 'landing', 'agent'] as const

/// Null for a link that opens nothing. None names a workspace, so each opens on the one showing.
export function linkTo(url: string | null, checks: readonly { name: string; path: string }[]): Kept | null {
  const [, web, path = '', query = ''] = /^(https?:\/\/[^/?#]*\/|[a-z][a-z0-9+.-]*:\/\/)([^?#]*)(?:\?([^#]*))?/i.exec(url ?? '') ?? []
  if (web === undefined) return null
  const [first, id, more] = path.replace(/\/$/, '').split('/')
  // The Mac window's kept address (mac/address.ts) says the workspace it is of, the agent, the row it was opened from
  // and what is behind a chat. No other link may.
  const own = web.toLowerCase() === 'fcwindow://'
  const said = (name: string): string | undefined => {
    const value = own ? new RegExp(`(?:^|&)${name}=([^&]*)`).exec(query)?.[1] : undefined
    return value ? decoded(value) : undefined
  }
  const to = (thing: Thing): Kept => ({ workspace: said('workspace') ?? null, thing })
  if (first === 'ticket' && id && more === undefined) {
    const asked = /(?:^|&)tab=([^&]*)/.exec(query)?.[1], part = PARTS.find(each => each === asked) ?? (own && asked === 'landing' ? asked : undefined)
    const agent = said('noagent') ? null : said('agent'), row = said('row'), from = ROWS.find(each => each === said('from'))
    const ticket = decoded(id)
    const thing: Thing = from && row ? { kind: from, id: row, ticket } : { kind: 'ticket', id: ticket }
    return { ...to(thing), ...((part || agent !== undefined) && { look: { ...(part && { part }), ...(agent !== undefined && { agent }) } }) }
  }
  // A question or a landing with no ticket has a page of its own.
  if (own && (first === 'need' || first === 'landing') && id && more === undefined) return to({ kind: first, id: decoded(id), ticket: null })
  if (id !== undefined) return null
  if (first === 'orchestrator') {
    const behind = said('behind')
    const under = behind?.toLowerCase().startsWith('fcwindow://') && !behind.includes('behind=') ? linkTo(behind, checks) : null
    return { ...to({ kind: 'chat' }), ...(under && { behind: under }), ...(under && said('over') && { over: true }) }
  }
  if (own && first === 'device') return to({ kind: first })
  const list = LISTS.find(each => each === first), page = PAGES.find(each => each === first), check = checks.find(each => each.path === first)
  if (list) return to({ kind: 'list', place: list })
  if (page) return to({ kind: page })
  return check ? to({ kind: 'check', id: `${check.name}${/(?:^|&)run=1(?:&|$)/.test(query) ? '?run' : ''}` }) : null
}

const decoded = (id: string): string => { try { return decodeURIComponent(id) } catch { return id } }
