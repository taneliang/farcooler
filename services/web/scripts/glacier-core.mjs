// Vite's (and so vitest's) resolution of Glacier's model, which lives in
// services/glacier-core (ov-1961) and is imported as '@farcooler/glacier-core/<layer>/<file>'.
// The core has no node_modules: `dedupe` makes its `react` this app's one React.
// (esbuild and tsc read the same mapping from tsconfig.json's `paths`; Metro's is
// services/native/metro.config.js.)
import { fileURLToPath } from 'node:url'

export const glacierCore = {
  alias: { '@farcooler/glacier-core': fileURLToPath(new URL('../../glacier-core/src', import.meta.url)) },
  dedupe: ['react'],
}
