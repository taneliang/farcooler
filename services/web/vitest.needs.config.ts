import { defineConfig } from 'vitest/config'

// These adapters exercise the actual Rust JSON bridge on the host, with no policy stub.
// The Web Push service worker's test runs here too: Node evaluates its script
// from a string, which workerd refuses.
export default defineConfig({ test: {
  include: ['test/needs.test.ts', 'test/fleet.test.ts', 'test/scope.test.ts', 'test/web-push-worker.test.ts', 'test/shared-hub.test.ts'],
  setupFiles: ['test/needs-core-setup.ts'],
  // Not `maxWorkers: 1`: a step's VITEST_MAX_FORKS would win over it (ov-1857).
  fileParallelism: false,
} })
