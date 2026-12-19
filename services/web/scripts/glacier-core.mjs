// Vite's (and so vitest's) resolution of the code this app shares with services/native:
// - Glacier's model, in services/glacier-core (ov-1961), imported as '@farcooler/glacier-core/<layer>/<file>';
// - the screens drawn in React Native everywhere (ov-2005), in services/native/src/shared, imported as
//   '@farcooler/screens/<file>', whose 'react-native' is react-native-web here.
// Neither folder has node_modules of its own here: `dedupe` makes their `react` this app's one React, and their
// react-native-web this app's (a bare name, so vitest.config.ts's optimizer knows it).
// (esbuild and tsc read the same mapping from tsconfig.json's `paths`, and from
// services/native/src/shared/tsconfig.json for the screens' own imports; Metro's is
// services/native/metro.config.js.)
import { fileURLToPath } from 'node:url'

const here = path => fileURLToPath(new URL(path, import.meta.url))

export const glacierCore = {
  alias: {
    '@farcooler/glacier-core': here('../../glacier-core/src'),
    '@farcooler/screens': here('../../native/src/shared'),
    'react-native': 'react-native-web',
  },
  dedupe: ['react', 'react-dom', 'react-native-web'],
}
