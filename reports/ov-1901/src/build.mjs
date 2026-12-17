// Writes ../options.html: every option's screens, drawn by the client's own
// stylesheets as they are in services/web/src/client now. No dependencies.
//   node reports/ov-1901/src/build.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { OPTIONS } from './screens.mjs'

const at = path => fileURLToPath(new URL(path, import.meta.url))
const client = file => readFileSync(at(`../../../services/web/src/client/${file}`), 'utf8')
const css = ['tokens.css', 'components.css', 'app.css', 'shell.css'].map(client).join('\n') + readFileSync(at('mock.css'), 'utf8')
const code = text => text.replace(/`([^`]+)`/g, '<code class="inline">$1</code>')
const PATHS = { a: 'New browser, runner you have', b: 'New runner', ab: 'Both paths', w: 'Wrong path' }

const viewer = OPTIONS.map(o => `<h2 id="option-${o.id}">Option ${o.id}: ${o.name}${o.recommended ? ' (recommended)' : ''}</h2><p>${code(o.line)}</p>` +
  o.screens.map(s => `<h3>${PATHS[s.path]}</h3><p>${code(s.caption)}</p><div class="pair"><iframe title="${s.id} at 1280" width="1280" height="${s.id.includes('-t-') ? 420 : 800}" loading="lazy" data-screen="${s.id}"></iframe><iframe title="${s.id} on a phone" width="390" height="${s.id.includes('-t-') ? 420 : 844}" loading="lazy" data-screen="${s.id}"></iframe></div>`).join('')).join('')

writeFileSync(at('../options.html'), `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ov-1901: onboarding options</title><style>${css}</style></head>
<body>
<template id="viewer"><main><h1>Adding a browser and adding a runner: three options</h1>
<nav>${OPTIONS.map(o => `<a href="#option-${o.id}">${o.id}. ${o.name}</a>`).join('')}<button type="button" id="theme">Light or Dark</button></nav>${viewer}</main></template>
${OPTIONS.flatMap(o => o.screens).map(s => `<template id="${s.id}">${s.html}</template>`).join('\n')}
<script>
const asked = new URLSearchParams(location.search)
const screen = asked.get('screen')
document.body.className = screen ? 'mock' : 'viewer'
document.body.append(document.getElementById(screen || 'viewer').content.cloneNode(true))
const paint = theme => {
  document.documentElement.dataset.theme = theme
  for (const frame of document.querySelectorAll('iframe')) frame.src = '?screen=' + frame.dataset.screen + '&theme=' + theme
}
paint(asked.get('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
document.getElementById('theme')?.addEventListener('click', () => paint(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'))
</script></body></html>
`)
console.log(`${OPTIONS.flatMap(o => o.screens).length} screens`)
