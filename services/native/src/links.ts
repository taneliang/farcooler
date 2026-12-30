/// Which link opens what (docs/app-navigation.md, "A link"). `checks` are the test setup's screens (test-setup/), which
/// only a test build has: in a normal build a link to one (`device?run=1`) opens nothing, and the app stays where it is
/// (ov-2044). On the web export a link is the page's own address, with the same path after its host.

import type { Link, Part, Thing } from '@farcooler/glacier-core/select/navigation'

const LISTS = ['needs', 'board', 'landings', 'home'] as const
const PAGES = ['plan', 'runner', 'account'] as const
const PARTS: readonly Part[] = ['activity', 'terminal', 'brief', 'changes', 'files']

/// Null for a link that opens nothing. None names a workspace, so each opens on the one showing.
export function linkTo(url: string | null, checks: readonly { name: string; path: string }[]): Link | null {
  const [, web, path = '', query = ''] = /^(https?:\/\/[^/?#]*\/|[a-z][a-z0-9+.-]*:\/\/)([^?#]*)(?:\?([^#]*))?/i.exec(url ?? '') ?? []
  if (web === undefined) return null
  const [first, id, more] = path.replace(/\/$/, '').split('/')
  const to = (thing: Thing): Link => ({ workspace: null, thing })
  if (first === 'ticket' && id && more === undefined) {
    const asked = /(?:^|&)tab=([^&]*)/.exec(query)?.[1], part = PARTS.find(each => each === asked)
    return { ...to({ kind: 'ticket', id: decoded(id) }), ...(part && { look: { part } }) }
  }
  if (id !== undefined) return null
  if (first === 'orchestrator') return to({ kind: 'chat' })
  const list = LISTS.find(each => each === first), page = PAGES.find(each => each === first), check = checks.find(each => each.path === first)
  if (list) return to({ kind: 'list', place: list })
  if (page) return to({ kind: page })
  return check ? to({ kind: 'check', id: `${check.name}${/(?:^|&)run=1(?:&|$)/.test(query) ? '?run' : ''}` }) : null
}

const decoded = (id: string): string => { try { return decodeURIComponent(id) } catch { return id } }
