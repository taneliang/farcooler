#!/usr/bin/env node
// Every story (ov-1919): each Glacier component and sheet alone, in each of its states, at 390, 768, 1024 and
// 1280 px, light and dark, in Chromium under the app's own content security policy (src/headers.ts `shellCsp`).
// For each one it checks that:
//
// - its picture matches the one checked in under test/stories/shots/ (visual regression);
// - axe finds nothing serious or critical (accessibility);
// - nothing is cut off: no sideways scroll, no dialog past the window or scrolled sideways, nothing inside a dialog
//   past its edges, no open menu or list outside the window or the dialog that holds it;
// - the page logs no error and no policy violation.
//
// A story with `keys` is also walked by keyboard at 390 and 1280 px: Enter opens it, focus goes in (and Tab stays
// in a dialog), Escape closes it, and focus is back on what opened it.
//
//   node test/browser/stories-check.mjs                       every story
//   node test/browser/stories-check.mjs --only runner-sheet   one file's (or `runner-sheet/SwitchOpen`, one story)
//   node test/browser/stories-check.mjs --update              accept the pictures as they are now
//   node test/browser/stories-check.mjs --serve 6006          browse the stories at http://localhost:6006
//   node test/browser/stories-check.mjs --shard 1/2           half the views and walks; CI runs both halves
//
// A picture that differs is written with its difference under --out (default $TMPDIR/stories-check). To accept the
// change, run with --update (and --only, to take just that one) and commit the pictures it wrote; it also deletes
// pictures whose story is gone.
//
// Pictures are drawn the same on any Linux (ov-1956): by playwright-core's own Chromium (the build package-lock.json
// pins), at device scale 1, with the DejaVu files in test/stories/fonts alone. A fontconfig of the check's own reads
// only that folder and answers every family with DejaVu Sans, or DejaVu Sans Mono for those in --font-mono, so no
// font of the machine's and no fallback is ever drawn. (Reading the system's DejaVu folder was not enough: CI's has
// fonts-dejavu-extra too, and there "Segoe UI" fell back to DejaVu Serif.) Elsewhere, or with CHROME_PATH, the
// pictures are skipped and said to be; every other check runs.
//
// A landing check passes FARCOOLER_WEB_TESTS (scripts/landing_policy.py): then only the story files whose bundle
// reads a changed path run, and all of them if a stylesheet, index.html or the stories' own setup changed. CI runs
// them all. Chromium comes from playwright-core (CHROME_PATH overrides it).

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { build } from 'esbuild'
import { chromium, webkit } from 'playwright-core'
import { STYLESHEETS, harnessHtml, styles } from '../../scripts/styles.mjs'

// Every story file, whole, so scripts/landing_reach.py sees what this check loads. A file in the folder that is
// missing here fails the check.
const FILES = [
  'test/stories/button.stories.tsx',
  'test/stories/field.stories.tsx',
  'test/stories/select.stories.tsx',
  'test/stories/menu.stories.tsx',
  'test/stories/list.stories.tsx',
  'test/stories/tabs.stories.tsx',
  'test/stories/dialog.stories.tsx',
  'test/stories/palette.stories.tsx',
  'test/stories/toast.stories.tsx',
  'test/stories/tooltip.stories.tsx',
  'test/stories/states.stories.tsx',
  'test/stories/viewer.stories.tsx',
  'test/stories/runner-sheet.stories.tsx',
  'test/stories/settings-sheet.stories.tsx',
  'test/stories/lost-sheet.stories.tsx',
  'test/stories/glacier-dialogs.stories.tsx',
  'test/stories/pane.stories.tsx',
]
const SETUP = ['test/browser/stories-check.mjs', 'test/stories/harness.tsx', 'test/stories/story.ts', 'test/stories/stories.css',
  'src/client/index.html', 'src/client/icons/sprite.svg', ...readdirSync('test/stories/fonts').map(f => `test/stories/fonts/${f}`), ...STYLESHEETS.filter(f => !f.startsWith('node_modules'))]
const SHOTS = 'test/stories/shots'
// Failures found and filed, each by the story (a prefix of `file/Story`), the axe rule and the ticket that fixes it.
// The check prints each one it meets; the ticket removes its line.
const KNOWN = [
  { story: 'toast/Failed', rule: 'aria-hidden-focus', ticket: 'ov-1928' },
  { story: 'toast/LongText', rule: 'aria-hidden-focus', ticket: 'ov-1928' },
  { story: 'toast/RefusedPasskey', rule: 'aria-hidden-focus', ticket: 'ov-1928' },
]
// The window's height at each width: a phone, a tablet upright and on its side, a laptop.
const SIZES = { 390: 844, 768: 1024, 1024: 768, 1280: 800 }
const THEMES = ['light', 'dark']
const FONTS = 'test/stories/fonts'
// A pixel differs when a channel moves by more than DELTA; a picture differs when more than PIXELS do.
const DELTA = 24
const PIXELS = 40

const args = process.argv.slice(2)
const flag = name => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const update = args.includes('--update')
const only = flag('--only')
const serve = flag('--serve')
const out = flag('--out') ?? join(tmpdir(), 'stories-check')
const workers = Number(flag('--workers') ?? 4)
// Which part of the views and walks this run takes (ov-2015). The parts together are all of them, each once.
const [, shard, shards] = (args.includes('--shard') ? /^([1-9]\d*)\/([1-9]\d*)$/.exec(flag('--shard') ?? '') ?? [] : [null, '1', '1']).map(Number)
assert.ok(shard <= shards, '--shard wants I/N with 1 <= I <= N')

// ------------------------------------------------------------------ what runs

const listed = readdirSync('test/stories').filter(f => f.endsWith('.stories.tsx')).map(f => `test/stories/${f}`)
assert.deepEqual([...listed].sort(), [...FILES].sort(), 'stories-check.mjs FILES must list every test/stories/*.stories.tsx')
// The stories are a dev tool: nothing the client ships may reach them.
for (const file of walk('src')) {
  if (/\.(ts|tsx|mjs|js)$/.test(file)) assert.doesNotMatch(readFileSync(file, 'utf8'), /test\/stories|\.stories['"]/, `${file} imports a story`)
}
function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
}

const stem = file => basename(file, '.stories.tsx')
const bundle = await build({
  entryPoints: Object.fromEntries(FILES.map(file => [stem(file), `story:${file}`])),
  bundle: true, write: false, outdir: 'a', format: 'esm', target: 'es2022', jsx: 'automatic', minify: true, metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error',
  plugins: [{
    name: 'story',
    setup(b) {
      b.onResolve({ filter: /^story:/ }, a => ({ path: a.path.slice(6), namespace: 'story' }))
      b.onLoad({ filter: /.*/, namespace: 'story' }, a => ({
        contents: `import { mount } from './test/stories/harness'\nimport * as file from './${a.path}'\nmount(file)\n`,
        resolveDir: process.cwd(), loader: 'tsx',
      }))
    },
  }],
})
const scripts = new Map(bundle.outputFiles.map(f => [`/a/${basename(f.path)}`, f.text]))
const reads = new Map(Object.values(bundle.metafile.outputs).filter(o => o.entryPoint)
  .map(o => [o.entryPoint.slice(6), Object.entries(o.inputs).filter(([, i]) => i.bytesInOutput > 0).map(([i]) => `services/web/${i}`)]))

let files = FILES.filter(file => !only || stem(file) === only.split('/')[0])
const selection = JSON.parse(process.env.FARCOOLER_WEB_TESTS || 'null')
if (selection && !only) {
  const changed = new Set(selection.related)
  if (!SETUP.some(f => changed.has(`services/web/${f}`))) files = files.filter(file => reads.get(file).some(p => changed.has(p)))
  console.log(`stories-check: the change reaches ${files.length} of ${FILES.length} story files${files.length ? `: ${files.map(stem).join(', ')}` : ''}`)
}

// ------------------------------------------------------------------ the page

const origin = serve ? `http://localhost:${serve}` : 'https://stories.test'
const files_ = { script: '/a/story.js', style: '/a/app.css', worker: '/a/worker.js', manifest: '/a/app.webmanifest' }
const headers = await build({ entryPoints: ['src/headers.ts'], bundle: true, write: false, format: 'esm', platform: 'neutral', logLevel: 'error' })
const { shellCsp } = await import(`data:text/javascript,${encodeURIComponent(headers.outputFiles[0].text)}`)
const css = Buffer.concat([styles(), readFileSync('test/stories/stories.css')])
const shell = harnessHtml()
const sprite = /<svg[^]*?<\/svg>/.exec(shell.slice(shell.indexOf('<body')))?.[0] ?? ''

/// The element with this id in index.html, whole: a sheet's own markup.
function markup(id) {
  const at = shell.indexOf(`id="${id}"`)
  assert.ok(at >= 0, `index.html has no #${id}`)
  const start = shell.lastIndexOf('<', at)
  const tag = /^<(\w+)/.exec(shell.slice(start))[1]
  const pattern = new RegExp(`<${tag}\\b|</${tag}>`, 'g')
  pattern.lastIndex = start
  let depth = 0
  for (let m = pattern.exec(shell); m; m = pattern.exec(shell)) {
    depth += m[0].startsWith('</') ? -1 : 1
    if (!depth) return shell.slice(start, m.index + m[0].length)
  }
  throw new Error(`#${id} never closes`)
}

const sheets = new Map()
async function pageFor(file) {
  if (!sheets.has(file)) {
    const meta = /sheet: '([^']+)'/.exec(readFileSync(file, 'utf8'))
    sheets.set(file, (meta?.[1].split(' ') ?? []).map(markup).join('\n'))
  }
  const script = `/a/${stem(file)}.js`
  const csp = shellCsp(origin, { ...files_, script })
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Story</title><link rel="stylesheet" href="/a/app.css"></head><body>${sprite}<main id="story"></main>${sheets.get(file)}<script type="module" src="${script}"></script></body></html>`
  return { html, csp, script }
}

async function respond(path, file) {
  if (path === '/a/app.css') return { contentType: 'text/css', body: css }
  if (scripts.has(path)) return { contentType: 'text/javascript', body: scripts.get(path) }
  const page = await pageFor(file)
  return { contentType: 'text/html', body: page.html, headers: { 'content-security-policy': page.csp } }
}

if (serve) {
  const index = FILES.map(file => `<li><a href="/${stem(file)}">${stem(file)}</a></li>`).join('')
  createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const file = FILES.find(f => `/${stem(f)}` === url.pathname)
    if (url.pathname === '/') return res.end(`<!doctype html><title>Stories</title><ul>${index}</ul>`)
    if (file && !url.searchParams.has('story')) {
      const names = /export const (\w+)/g
      const text = readFileSync(file, 'utf8')
      const links = [...text.matchAll(names)].map(m => `<li><a href="?story=${m[1]}">${m[1]}</a></li>`).join('')
      return res.end(`<!doctype html><title>${stem(file)}</title><ul>${links}</ul>`)
    }
    const answer = await respond(url.pathname, file ?? FILES[0])
    res.writeHead(200, { 'content-type': answer.contentType, ...answer.headers }).end(answer.body)
  }).listen(Number(serve), () => console.log(`stories-check: http://localhost:${serve}/`))
} else {
  await check()
}

// ------------------------------------------------------------------ the checks

async function check() {
  const pictures = process.platform === 'linux' && !process.env.CHROME_PATH
  if (!pictures) console.log('stories-check: NOT comparing pictures: they are drawn on Linux by playwright-core\'s own Chromium (no CHROME_PATH)')
  const fonts = mkdtempSync(join(tmpdir(), 'stories-fonts-'))
  // Each family the page asks for, in its own lookup, gets DejaVu first and bound strongly, so Chromium takes it as
  // the family's own font: the monospace stack's names DejaVu Sans Mono, every other name DejaVu Sans.
  const mono = ['monospace', ...readFileSync('src/client/tokens.css', 'utf8').match(/--font-mono:([^;]*);/)[1].split(',').map(f => f.trim().replace(/^"|"$/g, ''))]
  const prefer = (family, test = '') => `<match target="pattern">${test}<edit name="family" mode="prepend_first" binding="strong"><string>${family}</string></edit></match>`
  writeFileSync(join(fonts, 'fonts.conf'), `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <dir>${join(process.cwd(), FONTS)}</dir>
  <cachedir>${fonts}/cache</cachedir>
  ${prefer('DejaVu Sans')}
  ${[...new Set(mono)].map(f => prefer('DejaVu Sans Mono', `<test name="family" qual="any"><string>${f}</string></test>`)).join('\n  ')}
  <match target="font">
    <edit name="antialias" mode="assign"><bool>true</bool></edit>
    <edit name="hinting" mode="assign"><bool>false</bool></edit>
    <edit name="rgba" mode="assign"><const>none</const></edit>
  </match>
</fontconfig>
`)
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, env: { ...process.env, FONTCONFIG_FILE: join(fonts, 'fonts.conf') } })
  const safari = await webkit.launch()
  const axe = readFileSync('node_modules/axe-core/axe.min.js', 'utf8')
  const lab = await browser.newPage()
  rmSync(out, { recursive: true, force: true })
  const failures = []
  const drawn = new Set()
  const met = new Set()
  const retried = []

  // Every (file, story, theme, width), and the keyboard walks.
  const jobs = []
  for (const file of files) {
    const context = await browser.newContext()
    await context.route(`${origin}/**`, async route => route.fulfill(await respond(new URL(route.request().url()).pathname, file)))
    const page = await context.newPage()
    await page.goto(`${origin}/`)
    const stories = await page.evaluate(() => window.__stories)
    await context.close()
    for (const [name, spec] of Object.entries(stories)) {
      if (only?.includes('/') && only !== `${stem(file)}/${name}`) continue
      for (const theme of THEMES) {
        for (const width of Object.keys(SIZES).map(Number)) {
          jobs.push({ file, name, spec, theme, width })
          if (spec.keys && theme === 'light' && (width === 390 || width === 1280)) jobs.push({ file, name, spec, theme, width, walk: true })
          // What floats is laid out by each engine its own way: the owner's sheet was cut off in Safari alone.
          if (spec.window && theme === 'light') jobs.push({ file, name, spec, theme, width, engine: 'webkit' })
        }
      }
    }
  }

  for (const job of jobs) if (!job.walk && !job.engine) drawn.add(join(SHOTS, stem(job.file), `${job.name}.${job.theme}.${job.width}.png`))
  // Dealt out kind by kind: every second job would give one half nearly all the WebKit views and keyboard walks.
  const dealt = {}
  const mine = jobs.filter(j => {
    const kind = j.walk ? 'walk' : (j.engine ?? 'picture')
    dealt[kind] = (dealt[kind] ?? 0) + 1
    return (dealt[kind] - 1) % shards === shard - 1
  })
  const run = async (job, attempt = 1) => {
    const id = `${stem(job.file)}/${job.name} ${job.theme} ${job.width}${job.walk ? ' keyboard' : ''}${job.engine ? ` ${job.engine}` : ''}`
    const context = await (job.engine ? safari : browser).newContext({ viewport: { width: job.width, height: SIZES[job.width] }, deviceScaleFactor: 1, colorScheme: job.theme, reducedMotion: 'reduce' })
    await context.route(`${origin}/**`, async route => route.fulfill(await respond(new URL(route.request().url()).pathname, job.file)))
    const page = await context.newPage()
    // Generous: a busy machine (the landing check runs this beside other checks) loads a page slowly, not wrongly.
    page.setDefaultTimeout(20000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    const problems = []
    let retry = false
    try {
      await page.goto(`${origin}/?story=${job.name}`)
      await page.locator('body[data-ready]').waitFor()
      // What a story makes after it paints (a picture, a toast) says so with data-story-wait.
      await page.waitForFunction(() => !document.querySelector('[data-story-wait]') && [...document.images].every(i => i.complete))
      const spec = job.spec
      if (job.walk) await walkKeys(page, spec.keys)
      else {
        if (spec.focus) {
          await page.keyboard.press('Shift')
          await page.focus(spec.focus)
        }
        if (spec.click) await page.click(spec.click)
        await page.waitForTimeout(spec.click || spec.focus ? 150 : 30)
        // The picture first: it is wanted most when something else is wrong.
        const picture = pictures && !job.engine ? await compare(page, job, spec) : null
        if (picture) problems.push(picture)
        problems.push(...(await page.evaluate(cutOff)).map(cut => `cut off: ${cut}`))
        if (job.engine) throw problems.length ? new Error(problems.join('\n    ')) : null
        await page.evaluate(axe)
        // Base UI's focus guards are 1 px spans, aria-hidden, that hand focus on the moment they get it: axe reads
        // them as hidden content that holds focus, which they never do.
        const found = await page.evaluate(() => window.axe.run({ exclude: [['[data-base-ui-focus-guard]']] }, { resultTypes: ['violations'] }))
        const known = v => KNOWN.find(k => `${stem(job.file)}/${job.name}`.startsWith(k.story) && k.rule === v.id)
        for (const v of found.violations) if (known(v)) met.add(`${stem(job.file)}/${job.name}: axe ${v.id}, filed as ${known(v).ticket}`)
        problems.push(...found.violations.filter(v => (v.impact === 'serious' || v.impact === 'critical') && !known(v))
          .map(v => `axe ${v.id} (${v.impact}): ${v.help}: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join('; ')} (${v.nodes[0].failureSummary.replace(/\s+/g, ' ')})`))
      }
      problems.push(...errors.map(error => `the page said: ${error}`))
      if (problems.length) throw new Error(problems.join('\n    '))
    } catch (e) {
      // A page that timed out on a loaded machine is tried once more in a fresh window; a defect times out twice.
      if (e?.name === 'TimeoutError' && attempt === 1) retry = true
      else if (e) failures.push(`${id}:\n    ${e.message}`)
    } finally {
      await context.close()
    }
    if (retry) {
      retried.push(id)
      await run(job, 2)
    }
  }

  async function compare(page, job, spec) {
    const name = `${job.name}.${job.theme}.${job.width}.png`
    const dir = join(SHOTS, stem(job.file))
    const path = join(dir, name)
    const shot = spec.window
      ? await page.screenshot({ animations: 'disabled', caret: 'hide' })
      : await page.locator('.story-root').screenshot({ animations: 'disabled', caret: 'hide' })
    const had = existsSync(path) ? readFileSync(path) : null
    const diff = had ? await differs(had, shot) : { message: 'it has no picture yet' }
    if (!diff) return null
    if (update) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(path, shot)
      return null
    }
    const saved = join(out, stem(job.file))
    mkdirSync(saved, { recursive: true })
    writeFileSync(join(saved, name), shot)
    if (diff.image) writeFileSync(join(saved, name.replace('.png', '.diff.png')), Buffer.from(diff.image, 'base64'))
    return `the picture differs: ${diff.message} (${join(saved, name)}; --update accepts it)`
  }

  /// Null when the two pictures match, else what differs and a picture of where.
  async function differs(was, now) {
    return lab.evaluate(async ([a, b, delta, pixels]) => {
      const load = async data => {
        const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob())
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
        const g = canvas.getContext('2d')
        g.drawImage(bitmap, 0, 0)
        return { canvas, g, data: g.getImageData(0, 0, bitmap.width, bitmap.height) }
      }
      const [x, y] = await Promise.all([load(a), load(b)])
      if (x.data.width !== y.data.width || x.data.height !== y.data.height) {
        return { message: `it was ${x.data.width}×${x.data.height} and is ${y.data.width}×${y.data.height}` }
      }
      let count = 0
      const marked = y.g.getImageData(0, 0, y.data.width, y.data.height)
      for (let i = 0; i < x.data.data.length; i += 4) {
        const moved = Math.max(...[0, 1, 2, 3].map(c => Math.abs(x.data.data[i + c] - y.data.data[i + c])))
        if (moved > delta) {
          count++
          marked.data.set([255, 0, 255, 255], i)
        }
      }
      if (count <= pixels) return null
      y.g.putImageData(marked, 0, 0)
      const blob = await y.canvas.convertToBlob()
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let text = ''
      for (const byte of bytes) text += String.fromCharCode(byte)
      return { message: `${count} pixels changed`, image: btoa(text) }
    }, [was.toString('base64'), now.toString('base64'), DELTA, PIXELS])
  }

  let next = 0
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < mine.length) await run(mine[next++])
  }))

  // Pictures whose story is gone, when every story ran. `drawn` is every part's, so the first part alone looks.
  if (pictures && !only && files.length === FILES.length && shard === 1 && existsSync(SHOTS)) {
    for (const path of walk(SHOTS)) {
      if (drawn.has(path)) continue
      if (update) rmSync(path)
      else failures.push(`${path}: no story draws it (--update deletes it)`)
    }
  }
  await browser.close()
  await safari.close()
  rmSync(fonts, { recursive: true, force: true })
  const views = mine.filter(j => !j.walk).length
  for (const line of met) console.log(`stories-check: known: ${line}`)
  for (const id of retried) console.log(`stories-check: timed out once and was tried again: ${id}`)
  if (failures.length) {
    console.error(failures.map(f => `FAIL ${f}`).join('\n'))
    console.error(`stories-check: ${failures.length} of ${mine.length} failed${existsSync(out) ? `; pictures in ${out}` : ''}`)
    process.exit(1)
  }
  console.log(`stories-check: ${views} views of ${new Set(mine.map(j => `${j.file}/${j.name}`)).size} stories in ${files.length} files (${mine.filter(j => j.engine).length} of them in WebKit), and ${mine.length - views} keyboard walks, passed${shards > 1 ? ` (part ${shard} of ${shards}: ${mine.length} of ${jobs.length})` : ''}${update ? ' (pictures updated)' : ''}`)
}

/// Enter on the opener opens a `role`; focus is in it (Tab keeps it there in a dialog); Escape closes it and gives
/// focus back to the opener.
async function walkKeys(page, { opener, role }) {
  await page.keyboard.press('Shift')
  await page.focus(opener)
  const shown = role === 'dialog' ? '[role="dialog"], dialog[open]' : `[role="${role}"]`
  const count = () => page.evaluate(selector => [...document.querySelectorAll(selector)].filter(el => el.checkVisibility()).length, shown)
  const before = await count()
  await page.keyboard.press('Enter')
  const popup = page.locator(role === 'dialog' ? '[role="dialog"]:visible, dialog[open]' : `[role="${role}"]:visible`).last()
  await popup.waitFor()
  const holder = await popup.elementHandle()
  // Focus moves in a frame or two; a focus guard hands it on as soon as it gets it. Wait up to 2 s for it to settle
  // in the popup, or (past a native dialog's last control) on the browser's own controls, where the page sees none.
  const settles = (orOut = false) => page.waitForFunction(([el, out]) => el.contains(document.activeElement) || el === document.activeElement
    || (out && (!document.activeElement || document.activeElement === document.body)), [holder, orOut], { timeout: 2000 }).then(() => true, () => false)
  const inside = () => popup.evaluate(el => el.contains(document.activeElement) || el === document.activeElement)
  assert.ok(await settles(), `Enter on ${opener} opened a ${role} without moving focus into it`)
  if (role === 'dialog') {
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab')
      await settles(true)
      const at = await page.evaluate(() => {
        const el = document.activeElement
        return el && el !== document.body ? `${el.localName}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ').join('.')}` : ''}` : null
      })
      assert.ok(at === null || await inside(), `Tab ${i + 1} left the dialog for ${at}`)
    }
  }
  await page.keyboard.press('Escape')
  // Closing may take a frame or an exit animation: wait for it, up to 5 s.
  await page.waitForFunction(([selector, n]) => [...document.querySelectorAll(selector)].filter(el => el.checkVisibility()).length === n,
    [shown, before], { timeout: 5000 }).catch(() => {})
  assert.equal(await count(), before, `Escape did not close just the ${role}`)
  assert.ok(await page.locator(opener).evaluate(el => el === document.activeElement), `Escape did not give focus back to ${opener}`)
}

/// In the page: what is cut off, in words.
function cutOff() {
  const problems = []
  const name = el => `${el.localName}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].join('.')}` : ''}${el.getAttribute('role') ? `[role=${el.getAttribute('role')}]` : ''}`
  const width = innerWidth
  const height = innerHeight
  const wide = document.scrollingElement.scrollWidth
  if (wide > width + 1) problems.push(`the page scrolls sideways: ${wide} px in ${width}`)
  const shown = el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true })
  const out = (r, box) => r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1
  const viewport = { left: 0, top: 0, right: width, bottom: height }
  const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')].filter(shown)
  for (const dialog of dialogs) {
    const box = dialog.getBoundingClientRect()
    if (box.left < -1 || box.right > width + 1) problems.push(`${name(dialog)} runs past the window: ${Math.round(box.left)} to ${Math.round(box.right)} of ${width}`)
    if (dialog.scrollLeft) problems.push(`${name(dialog)} is scrolled sideways by ${Math.round(dialog.scrollLeft)} px`)
    if (dialog.scrollWidth > dialog.clientWidth + 1) problems.push(`${name(dialog)} scrolls sideways: ${dialog.scrollWidth} px in ${dialog.clientWidth}`)
    // Not in the dialog's own popups: those are checked against the window below.
    for (const el of dialog.querySelectorAll('*')) {
      if (el.closest('.ui-position, [role="listbox"], [role="menu"]') || !shown(el)) continue
      const r = el.getBoundingClientRect()
      // Base UI's hidden input and focus guards: a pixel, out of sight on purpose.
      if (r.width <= 1 || r.height <= 1) continue
      // And the invisible layer a popup lays over the window to catch a click outside it.
      if (el.getAttribute('role') === 'presentation' && getComputedStyle(el).position === 'fixed') continue
      if (r.left < box.left - 1 || r.right > box.right + 1) {
        problems.push(`${name(el)} runs past ${name(dialog)}'s side: ${Math.round(r.left)} to ${Math.round(r.right)}, in ${Math.round(box.left)} to ${Math.round(box.right)}`)
        break
      }
    }
  }
  for (const popup of document.querySelectorAll('[role="listbox"], [role="menu"]')) {
    if (!shown(popup)) continue
    // A list scrolls inside its popup: the popup's box is what shows.
    const r = (popup.closest('.ui-menu') ?? popup).getBoundingClientRect()
    if (out(r, viewport)) problems.push(`${name(popup)} runs past the window`)
    // Placed in a dialog that scrolls, it is cut off at the dialog's edge; a fixed one is placed against the window.
    const holder = popup.parentElement?.closest('dialog[open]')
    const fixed = getComputedStyle(popup.closest('.ui-position') ?? popup).position === 'fixed'
    if (holder && !fixed && getComputedStyle(holder).overflow !== 'visible' && out(r, holder.getBoundingClientRect())) {
      problems.push(`${name(popup)} is drawn outside ${name(holder)}, which cuts it off`)
    }
  }
  return problems
}

