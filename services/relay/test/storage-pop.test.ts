import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'

/// A test that keeps workerd busy past 5 s still gets its storage popped. It
/// failed "Network connection lost" after passing, until `vitest.config.ts`
/// lengthened the keep-alive of the server the pool pops over (ov-1805). The
/// migration comparison took that long on a busy runner and failed the landing
/// gate. Nothing shorter than the 5 s reaches it.
it('pops the storage of a test that ran longer than 5 s', async () => {
  const db = (env as any).SCRATCH as D1Database
  const until = Date.now() + 6_000
  let answered = 0
  // Queries, not a sleep: an idle workerd sees the close and reconnects.
  while (Date.now() < until) answered += (await db.prepare('SELECT 1').all()).results.length
  expect(answered).toBeGreaterThan(0)
})
