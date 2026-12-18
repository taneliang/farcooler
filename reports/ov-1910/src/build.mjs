// Writes ../options.html from the images capture-today.mjs and capture-options.mjs made.
// node reports/ov-1910/src/build.mjs
import { readFileSync, writeFileSync } from 'node:fs'
const here = new URL('.', import.meta.url)
const { DEVICES, OPTIONS, SCENES } = await import(new URL('layouts.mjs', here))
const manifest = JSON.parse(readFileSync(new URL('../options/manifest.json', here), 'utf8'))
const SCALE = 0.42
const names = {
  1: ['Option 1 · Two-up', 'A list and the thing it opened, side by side. The orchestrator is a sheet until there is room to dock it. Recommended.'],
  2: ['Option 2 · Orchestrator beside', 'One column of page, and the orchestrator always docked beside it from the iPad up. Lists open by drilling in.'],
  3: ['Option 3 · Panels', 'Everything is a panel with a minimum width. As many show as fit; the rest scroll in. Terminals are panels too.'],
}
const note = {
  1: {
    needs: 'List left, the open item right. Upright and tall (669, 834) the split is top/bottom on a phone and side by side on an iPad. On the Duo sideways the seam sits at the fold.',
    ticket: 'The Board stays as the list; the ticket opens beside it, not on top of it. Today a ticket replaces the Board.',
    orch: 'Under 1180 the orchestrator is a sheet over the right-hand pane. From 1180 it docks.',
    term: 'Two terminals: stacked on a tall page, side by side on a wide one. A third needs 1376 plus a docked pane.',
  },
  2: {
    needs: 'Needs you is one column; the item opens in place. The orchestrator is always there on the right.',
    ticket: 'The ticket is the whole page, with its own Back. The orchestrator stays on the right.',
    orch: 'The orchestrator is always docked from 744 wide. Under that it is the Home tab.',
    term: 'One terminal beside the orchestrator; two only from 1210.',
  },
  3: {
    needs: 'A strip of panels. What does not fit peeks in at the edge; swipe or press ] to bring it in.',
    ticket: 'Board, ticket, orchestrator, in a row. The strip keeps the ticket in the middle.',
    orch: 'Scrolled right: the ticket and the orchestrator share the screen; the list is a peek on the left.',
    term: 'Each terminal is a panel: one on an iPad upright, two on the Duo and the iPad sideways, three on a 13 inch.',
  },
}
const fig = (opt, scene, dev, d) => {
  const f = k => manifest[`${opt}/${scene}/${dev}/${k}`]
  return `<figure style="width:${Math.round(d.w * SCALE)}px"><a href="options/${f('light')}"><img class="L" src="options/${f('light')}" alt="${names[opt][0]}, ${SCENES[scene]}, ${d.name}, light"></a><a href="options/${f('dark')}"><img class="D" src="options/${f('dark')}" alt="${names[opt][0]}, ${SCENES[scene]}, ${d.name}, dark"></a><figcaption>${d.name}</figcaption></figure>`
}
const section = opt => `<section id="o${opt}"><h2>${names[opt][0]}</h2><p>${names[opt][1]}</p>${Object.entries(SCENES).map(([scene, title]) => `<h3>${title}</h3><p class="n">${note[opt][scene]}</p><div class="strip">${Object.entries(DEVICES).map(([dev, d]) => fig(opt, scene, dev, d)).join('')}</div>`).join('')}</section>`
const today = (screen, sizes) => `<div class="strip">${sizes.map(([size, w, label]) => `<figure style="width:${Math.round(w * SCALE)}px"><a href="today/${screen}-${size}-light.png"><img class="L" src="today/${screen}-${size}-light.png" alt="Today, ${screen}, ${label}, light"></a><a href="today/${screen}-${size}-dark.png"><img class="D" src="today/${screen}-${size}-dark.png" alt="Today, ${screen}, ${label}, dark"></a><figcaption>${label}</figcaption></figure>`).join('')}</div>`
const SIZES = [['duo-outer-portrait', 382, 'Duo folded 382'], ['duo-outer-landscape', 594, 'Duo folded sideways 594 × 368'], ['duo-inner-portrait', 669, 'Duo open 669'], ['ipad-mini-portrait', 744, 'iPad mini 744'], ['ipad-11-portrait', 834, 'iPad 11″ 834'], ['duo-inner-landscape', 951, 'Duo open sideways 951 × 585'], ['ipad-mini-landscape', 1133, 'iPad mini sideways 1133'], ['ipad-11-landscape', 1210, 'iPad 11″ sideways 1210'], ['ipad-13-landscape', 1376, 'iPad 13″ sideways 1376']]
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>ov-1910 · Far Cooler on a tablet and a dual-screen phone</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#15181c;--mut:#545b65;--line:#d9dde2}
@media(prefers-color-scheme:dark){:root{--bg:#16181b;--fg:#e5e7ea;--mut:#a2a8b0;--line:#30343a}}
html[data-t=light]{color-scheme:light;--bg:#fff;--fg:#15181c;--mut:#545b65;--line:#d9dde2}html[data-t=dark]{color-scheme:dark;--bg:#16181b;--fg:#e5e7ea;--mut:#a2a8b0;--line:#30343a}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}main{max-width:1100px;margin:0 auto;padding:16px}
h1{font-size:26px}h2{font-size:22px;margin-top:48px;border-top:1px solid var(--line);padding-top:16px}h3{font-size:17px;margin:24px 0 2px}.n{margin:0 0 8px;color:var(--mut);font-size:14px}
nav{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line);padding:8px 16px;display:flex;gap:16px;flex-wrap:wrap;align-items:center}nav a{color:inherit}
button{font:inherit;min-height:44px;padding:0 16px;border-radius:8px;border:1px solid var(--line);background:none;color:inherit}
.strip{display:flex;gap:12px;align-items:flex-start;overflow-x:auto;padding:4px 0 12px}figure{margin:0;flex:none}figure img{width:100%;display:block;border:1px solid var(--line);border-radius:6px}figcaption{font-size:12px;color:var(--mut);margin-top:2px}
.D{display:none}html[data-t=dark] .L{display:none}html[data-t=dark] .D{display:inline}html[data-t=light] .D{display:none}
@media(prefers-color-scheme:dark){html:not([data-t]) .L{display:none}html:not([data-t]) .D{display:block}}
html[data-t=dark] figure .D{display:block}
</style></head><body>
<nav><strong>ov-1910</strong><a href="#today">Today</a><a href="#o1">1 · Two-up</a><a href="#o2">2 · Beside</a><a href="#o3">3 · Panels</a><button id="t" type="button">Light / Dark</button></nav>
<main>
<h1>Far Cooler on a tablet and a dual-screen phone</h1>
<p>Every picture is drawn at its real width, scaled to ${SCALE * 100}%. Click one for the full-size PNG. The dashed red line is the fold when the iPhone Duo is half open; flat, there is none. The words are in <a href="README.md">README.md</a>.</p>
<section id="today"><h2>Today</h2><p class="n">Glacier as built, on a base of ${'51f3083'}, with ov-1751's mock content. Real stylesheets and screens.</p>
${[['needs', 'Needs you'], ['board', 'Board'], ['home', 'Home (the orchestrator on a phone; the Board above 680)'], ['landings', 'Landings']].map(([s, t]) => `<h3>${t}</h3>${today(s, SIZES)}`).join('')}</section>
${[1, 2, 3].map(section).join('')}
</main><script>
const r=document.documentElement;document.getElementById('t').onclick=()=>{r.dataset.t=(r.dataset.t||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'))==='dark'?'light':'dark'}
</script></body></html>`
writeFileSync(new URL('../options.html', here), html)
