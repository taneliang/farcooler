import { env } from 'cloudflare:test'
import { expect, it } from 'vitest'

// The pool's storage push and pop must outlast a test that keeps workerd busy:
// Node's default closes an idle connection to their server after 5 s, and the
// pop sent on it then failed a test whose body had passed (ov-1805). The server
// is in the vitest process, where no test can move its clock, so this reads the
// idle limit that process gives its servers (`vitest.config.ts`) rather than
// keep workerd busy for 6 s of real time to meet it (ov-1806).
it('keeps the pool’s storage connections open longer than any test runs', () => {
  const { IDLE_CONNECTION_MS, TEST_TIMEOUT_MS } = env as unknown as { IDLE_CONNECTION_MS: number; TEST_TIMEOUT_MS: number }
  expect(IDLE_CONNECTION_MS).toBeGreaterThan(TEST_TIMEOUT_MS)
})
