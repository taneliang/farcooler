// The relay's join routes, as far as the page and the CLI can tell (ov-1490);
// the relay's own rules are services/relay/test/join.test.ts's.

import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'

const hex = () => randomBytes(32).toString('hex')
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
/// A key line without its comment.
const bare = line => String(line).split(' ').slice(0, 2).join(' ')
const DAY = 86_400_000

export async function startJoinStub() {
  const tickets = new Map()
  const claims = new Map()
  const replies = new Map()
  const audit = []
  /// Each runner token handed out, and the runner it names.
  const paired = new Map()
  /// The connect waiting for its code to be typed.
  let connecting = null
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
    // A paired runner asking which account lists it, and a second connect.
    if (request.url === '/v1/runner/account') {
      const name = paired.get(String(request.headers.authorization).replace('Bearer ', ''))
      return name ? answer({ account: 'acct-test', email: 'owner@example.com', runner: name }) : answer({ error: 'not found' }, 404)
    }
    if (request.url === '/v1/connect/start') {
      connecting = { name: body.name, createdAt: Date.now() }
      return answer({ code: 'BCDF-GHJK', secret: hex(), interval: 1 })
    }
    if (request.url === '/v1/connect/poll') return answer({ error: 'waiting' }, 409)
    const route = request.url.replace('/v1/join/', '')
    if (route === 'check') {
      if (tickets.get(body.ticket)?.claim !== null) return answer({ error: 'not found' }, 404)
      return answer({ ok: true, listed: runners.find(r => r.key && r.key === bare(body.runnerKey))?.name ?? null })
    }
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
      if (!ticket || ticket.registered) return answer({ error: 'not found' }, 404)
      if (!ticket.approved) return answer({ error: 'waiting' }, 409)
      if (!String(body.proof).includes('BEGIN SSH SIGNATURE') || !String(body.runnerKey).startsWith('ssh-ed25519 ')) return answer({ error: 'proof' }, 403)
      ticket.registered = true
      const already = runners.some(r => r.name === body.name)
      if (!already) runners.push({ id: `dir-${body.name}`, name: body.name, lastSeenAt: Date.now(), access: [{ user: 'acct-test' }] })
      runners.find(r => r.name === body.name).key = bare(body.runnerKey)
      audit.push('runner.registered')
      const token = hex()
      paired.set(token, body.name)
      return answer({ runner: `dir-${body.name}`, team: 'team-personal', token, name: body.name, already, ...(ticket.session && { session: ticket.session }) })
    }
    if (route === 'done') {
      const ticket = claims.get(body.claim)
      if (!ticket?.registered || ticket.letIn) return answer({ error: 'not found' }, 404)
      ticket.letIn = { sessionExpiresAt: body.sessionExpiresAt ?? null }
      return answer({ ok: true })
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
    /// The listed runner of `at`'s name is `at` itself: it has the key it
    /// joined with, which the account knows it by (ov-2040).
    knows(at) {
      const file = join(at.runtime, 'runner-key')
      if (!existsSync(file)) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', '', '-f', file])
      runners.find(r => r.name === at.name).key = bare(execFileSync('ssh-keygen', ['-y', '-f', file], { encoding: 'utf8' }).trim())
    },
    /// What the page calls through the Worker, or null for a route the shell
    /// server answers.
    async page(request) {
      const path = new URL(request.url).pathname
      if (!path.startsWith('/api/relay/')) return null
      const route = path.slice('/api/relay/'.length)
      const body = await request.json().catch(() => ({}))
      if (route === 'directory/me') return json({ user: { id: 'acct-test', email: 'owner@example.com' }, teams: [{ id: 'team-personal', personal: true, role: 'admin' }] })
      // `complete`: a runner is listed once it has joined and not before, so
      // rtc-stub.mjs adds none of its own.
      if (route === 'directory/teams/runners') return json({ runners: runners.map(({ key: _, ...r }) => r), complete: true })
      if (route === 'connect/look') {
        if (!connecting || body.code !== 'BCDF-GHJK') return json({ error: 'not found' }, 404)
        const mine = runners.find(r => r.name === connecting.name)
        return json({ ...connecting, place: null, inAccount: mine ? { name: mine.name, grantKey: null } : null })
      }
      if (route === 'join/ticket') {
        const ticket = hex()
        tickets.set(ticket, { ceremony: body.ceremony, claim: null, approved: false })
        return json({ ticket, team: 'team-personal', expiresAt: Date.now() + 120_000 })
      }
      if (route === 'join/approve') {
        const ticket = [...claims.values()].find(t => t.ceremony === body.ceremony)
        if (!ticket) return json({ error: 'not found' }, 404)
        ticket.approved = true
        ticket.session = body.session ?? null
        audit.push('runner.join_approved')
        return json({ ok: true })
      }
      if (route === 'join/state') {
        const ticket = [...claims.values()].find(t => t.ceremony === body.ceremony && t.approved)
        if (!ticket) return json({ error: 'not found' }, 404)
        return json({ state: ticket.letIn ? 'let_in' : ticket.registered ? 'registered' : 'waiting', sessionExpiresAt: ticket.letIn?.sessionExpiresAt ?? null })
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
