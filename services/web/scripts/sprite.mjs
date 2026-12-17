// Writes the one icon sprite (ov-1741): src/client/icons/sprite.svg, which
// build.mjs and the browser checks put into index.html once, and the names it
// holds, src/client/ui/icon-names.ts. A control draws an icon with
// `<svg><use href="#i-name"/></svg>`, so no row carries an icon's paths.
// The icons are Lucide's (ISC licence, Copyright (c) Lucide Contributors),
// from lucide-static; the status glyph's shapes (s-*) are our own.
// token-lint.mjs fails while either file is out of date.
//
//   node scripts/sprite.mjs        (in services/web)

import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const SPRITE = 'src/client/icons/sprite.svg'
export const NAMES = 'src/client/ui/icon-names.ts'

const ICONS = [
  'arrow-down-to-line', 'arrow-left', 'arrow-up', 'bell', 'check', 'chevron-down', 'chevrons-up-down', 'command',
  'ellipsis', 'eye', 'file-text', 'gauge', 'git-merge', 'hammer', 'house', 'inbox', 'kanban', 'keyboard', 'link', 'message-square', 'panel-left',
  'panel-right', 'paperclip', 'pencil', 'plus', 'rotate-ccw', 'route', 'search', 'server', 'settings-2', 'sparkle', 'square',
  'square-terminal', 'workflow', 'x',
]

// Each shape is one color, `currentColor`, so the use that draws it picks it.
const STATUS = {
  ring: '<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor"/>',
  centre: '<circle cx="8" cy="8" r="2.5" fill="currentColor"/>',
  // A thick stroke on a small circle draws the wedge that fills like a clock;
  // the use's stroke-dasharray says how far.
  fill: '<circle cx="8" cy="8" r="2.25" pathLength="100" transform="rotate(-90 8 8)" fill="none" stroke="currentColor"/>',
  disc: '<circle cx="8" cy="8" r="7" fill="currentColor"/>',
  done: '<path d="m5 8.2 2.1 2.1L11.2 6" fill="none" stroke="currentColor"/>',
  fail: '<path d="m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8" fill="none" stroke="currentColor"/>',
}

export function sprite() {
  const icons = ICONS.map(name => {
    const body = readFileSync(`node_modules/lucide-static/icons/${name}.svg`, 'utf8')
      .match(/<svg[^>]*>([\s\S]*)<\/svg>/)[1].replace(/\s*\n\s*/g, '').replace(/ \/>/g, '/>')
    return `<symbol id="i-${name}" viewBox="0 0 24 24">${body}</symbol>`
  })
  const status = Object.entries(STATUS).map(([name, body]) => `<symbol id="s-${name}" viewBox="0 0 16 16">${body}</symbol>`)
  return `<svg xmlns="http://www.w3.org/2000/svg" class="ui-sprite" width="0" height="0" aria-hidden="true">
<!-- Written by scripts/sprite.mjs. Icons: Lucide (https://lucide.dev), ISC licence, Copyright (c) Lucide Contributors. -->
${[...icons, ...status].join('\n')}
</svg>
`
}

export const names = () => `// Written by scripts/sprite.mjs: the icons in the sprite. Don't edit.

export type IconName =
${ICONS.map(name => `  | '${name}'`).join('\n')}
`

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(SPRITE, sprite())
  writeFileSync(NAMES, names())
}
