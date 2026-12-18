// Run from services/relay: npx vitest run --config ../../reports/ov-1927/evidence/relay-proofs/vitest.proofs.config.ts
import { fileURLToPath } from 'node:url'
import { relayTestConfig } from '../../../../services/relay/vitest.config'
import { defineWorkersConfig } from '../../../../services/relay/node_modules/@cloudflare/vitest-pool-workers/dist/config/index.cjs'
const at = (p: string) => fileURLToPath(new URL(p, import.meta.url))
export default defineWorkersConfig(async () => {
  const c: any = await relayTestConfig({ isolated: true })
  c.root = at('../../../../services/relay')
  c.test.include = [at('./proofs.test.ts')]
  c.test.exclude = []
  c.test.setupFiles = [at('../../../../services/relay/test/migrations.ts')]
  c.test.poolOptions.workers.main = at('../../../../services/relay/src/index.ts')
  c.server.fs.allow.push(at('.'))
  return c
})
