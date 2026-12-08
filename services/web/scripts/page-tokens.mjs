// Writes src/page-tokens.ts: tokens.css's variables for the Worker's own pages
// (src/pages.ts), which can't link the app's stylesheet (ov-1741).
// token-lint.mjs fails while the file is out of date.
//
//   node scripts/page-tokens.mjs        (in services/web)

import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const OUT = 'src/page-tokens.ts'

export function pageTokens(css) {
  const small = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s*\n\s*/g, ' ').replace(/\s{2,}/g, ' ').trim()
  return `// Written by scripts/page-tokens.mjs from src/client/tokens.css. Don't edit.

export const PAGE_TOKENS = ${JSON.stringify(small)}
`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(OUT, pageTokens(readFileSync('src/client/tokens.css', 'utf8')))
}
