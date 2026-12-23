// The app's Board screen as it draws what a Glacier root holds, for
// remote-walk.mjs (ov-2022): the shared screen with the app's own kit
// (src/shared/Board.tsx, src/screens/board-kit.tsx), through react-native-web
// and React's server renderer, so in one pass and with no layout. It returns
// the text drawn. How it looks is shell-shots.mjs's.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const app = fileURLToPath(new URL('..', import.meta.url))
/// The web client's own esbuild: this package has none.
const { build } = createRequire(new URL('../../web/package.json', import.meta.url))('esbuild')

export async function boardDrawer(scratch) {
  const outfile = join(scratch, 'board.cjs')
  await build({
    stdin: {
      resolveDir: join(app, 'src'), loader: 'tsx',
      contents: `
        import { createElement } from 'react'
        import { renderToStaticMarkup } from 'react-dom/server'
        import { GlacierContext } from '@farcooler/glacier-core/select/hooks'
        import { Board } from './shared/Board'
        import { boardKit } from './screens/board-kit'
        export const draw = (glacier, props) => renderToStaticMarkup(createElement(GlacierContext.Provider, { value: glacier },
          createElement(Board, { title: 'Board', kit: boardKit, age: () => '', tab: null, onTab() {}, onOpen() {}, narrow: true, ...props })))`,
    },
    outfile, bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', logLevel: 'error',
    // One React, the app's, for glacier-core too, as Metro has it.
    nodePaths: [join(app, 'node_modules')],
    alias: { react: join(app, 'node_modules/react'), 'react-native': 'react-native-web', '@farcooler/glacier-core': join(app, '../glacier-core/src') },
    plugins: [{
      name: 'app',
      setup(b) {
        // The app's half of the shared screens, as metro.config.js picks it.
        b.onResolve({ filter: /^\.\/web$/ }, () => ({ path: join(app, 'src/shared/web.app.ts') }))
        // A phone's pointer: the real file asks a browser window for it.
        b.onResolve({ filter: /^\.\/touch$/ }, () => ({ path: 'touch', namespace: 'phone' }))
        b.onLoad({ filter: /.*/, namespace: 'phone' }, () => ({ contents: 'export const useTouch = () => true' }))
      },
    }],
  })
  const { draw } = (await import(pathToFileURL(outfile).href)).default
  return (glacier, props) => draw(glacier, props).replace(/<[^>]*>/g, '\n').replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}
