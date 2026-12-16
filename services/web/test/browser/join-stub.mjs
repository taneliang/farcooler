// The relay's join routes, as far as the page and the CLI can tell (ov-1490);
// the relay's own rules are services/relay/test/join.test.ts's.

import { once } from 'node:events'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'

const hex = () => randomBytes(32).toString('hex')
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
const DAY = 86_400_000

export async function startJoinStub() {
  const tickets = new Map()
  const claims = new Map()
  const replies = new Map()
  const audit = []
  // The account already has a runner this browser has never been added to.
  const runners = [{ id: 'dir-build-box', name: 'build-box', lastSeenAt: Date.now() - 3 * DAY, access: [{ user: 'acct-test' }] }]
  const put = (ceremony, sealed) => replies.set(ceremony, [{ sealed, posted_by: 'acct-test', posted_by_email: 'owner@example.com' }])

  /// What the CLI calls, over real HTTP on loopback.
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    const body = JSON.parse(text || '{}')
    const answer = (value, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(value))
    }
    const route = request.url.replace('/v1/join/', '')
    if (route === 'check') return tickets.get(body.ticket)?.claim === null ? answer({ ok: true }) : answer({ error: 'not found' }, 404)
    if (route === 'reply') {
      const ticket = tickets.get(body.ticket)
      if (!ticket || ticket.claim !== null) return answer({ error: 'not found' }, 404)
      ticket.claim = hex()
      claims.set(ticket.claim, ticket)
      put(ticket.ceremony, body.sealed)
      return answer({ claim: ticket.claim })
    }
    if (route === 'register') {
      const ticket = claims.get(body.claim)
      if (!ticket) return answer({ error: 'not found' }, 404)
      if (!ticket.approved) return answer({ error: 'waiting' }, 409)
      if (!String(body.proof).includes('BEGIN SSH SIGNATURE') || !String(body.runnerKey).startsWith('ssh-ed25519 ')) return answer({ error: 'proof' }, 403)
      claims.delete(body.claim)
      if (!runners.some(r => r.name === body.name)) runners.push({ id: `dir-${body.name}`, name: body.name, lastSeenAt: Date.now(), access: [{ user: 'acct-test' }] })
      audit.push('runner.registered')
      return answer({ runner: `dir-${body.name}`, team: 'team-personal', token: hex() })
    }
    answer({ error: 'not found' }, 404)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')

  return {
    relay: `http://127.0.0.1:${server.address().port}`,
    audit,
    runners,
    close: () => server.close(),
    /// What the page calls through the Worker, or null for a route the shell
    /// server answers.
    async page(request) {
      const path = new URL(request.url).pathname
      if (!path.startsWith('/api/relay/')) return null
      const route = path.slice('/api/relay/'.length)
      const body = await request.json().catch(() => ({}))
      if (route === 'directory/me') return json({ user: { id: 'acct-test', email: 'owner@example.com' }, teams: [{ id: 'team-personal', personal: true, role: 'admin' }] })
      if (route === 'directory/teams/runners') return json({ runners })
      if (route === 'join/ticket') {
        const ticket = hex()
        tickets.set(ticket, { ceremony: body.ceremony, claim: null, approved: false })
        return json({ ticket, team: 'team-personal', expiresAt: Date.now() + 120_000 })
      }
      if (route === 'join/approve') {
        const ticket = [...claims.values()].find(t => t.ceremony === body.ceremony)
        if (!ticket) return json({ error: 'not found' }, 404)
        ticket.approved = true
        audit.push('runner.join_approved')
        return json({ ok: true })
      }
      if (route === 'ceremony/reply') {
        const waiting = replies.get(body.ceremony)
        replies.delete(body.ceremony)
        return waiting ? json({ replies: waiting }) : json({ error: 'not found' }, 404)
      }
      if (route === 'ceremony/reply/post') {
        put(body.ceremony, body.sealed)
        return json({ ok: true })
      }
      return null
    },
  }
}
