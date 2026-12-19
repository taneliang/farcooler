import { fileURLToPath } from 'node:url'

import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config'

import { glacierCore } from './scripts/glacier-core.mjs'

// Tests run inside workerd. The relay and the ASSETS binding are the two
// things each test plays (test/helpers.ts), so a test controls every byte the
// Worker reads.
export default defineWorkersConfig({
  // Glacier's model is services/glacier-core (ov-1961).
  resolve: glacierCore,
  // As scripts/build.mjs defines it.
  define: { __SHARED_WORKER__: JSON.stringify('/a/shared-worker.0123456789abcdef.js') },
  // test/config.test.ts reads this Worker's wrangler.toml and the relay's, and
  // test/needs.test.ts the fixture every client decodes (repo test/fixtures).
  server: { fs: { allow: [fileURLToPath(new URL('../..', import.meta.url))] } },
  test: {
    // react-native-web (Needs you, ov-2005) reaches CommonJS (inline-style-prefixer's
    // helpers) that workerd's module loader can't run: bundled to ESM first, as
    // @cloudflare/vitest-pool-workers advises for CommonJS dependencies.
    deps: { optimizer: { ssr: { enabled: true, include: ['react-native-web'] } } },
    // The workflow card's two Node scripts take a compiled-modules directory
    // as an argument, so vitest running them bare would only fail. They run
    // through scripts/workflow-test.mjs (npm run test:workflow).
    exclude: ['test/needs.test.ts', 'test/fleet.test.ts', 'test/scope.test.ts', 'test/web-push-worker.test.ts', 'test/shared-hub.test.ts', '**/node_modules/**', 'test/workflow.test.mjs', 'test/workflow-session.test.mjs'],
    poolOptions: {
      workers: {
        singleWorker: true,
        miniflare: { compatibilityDate: '2026-01-15' },
      },
    },
  },
})
