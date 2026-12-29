// A stand-in for `adb` and the phone behind it, for parts-walk.test.mjs
// (ov-2088): a tab bar over a thread of lines, and two lists of 600 rows, which
// post to the local test setup what the app would. It shows that the walk can
// tell a part that works from one that doesn't, and nothing about the app.
//
//   PHONE_STATE  a file it keeps between calls
//   PHONE_IS     JSON: `tablet`; `duo`, with it, for a window of iPhone Duo's size; and `fault`, one thing wrong:
//     moved, forgot   another tab and back moves the thread, or empties the box
//     pixel, two      as moved, by one pixel, which is rounding, or by two
//     uneven          another tab and back moves one line of the thread by a pixel, which is rounding too
//     remade          a turn makes the pane again
//     over            the pane stays over the Board
//     asking          the thread never leaves its questions
//     stuck           the thread doesn't scroll
//     still           the lists take no swipe
//
// With two columns a list's page is the second, and a swipe outside it moves nothing. While its tickets change, there
// is no screen to dump.
//     crashed         a turn stops the app, as Android's tabs did (ov-2120)
//     under           the docked pane's box is under the system's bar, which has the tap (ov-2120)
//     slow            nothing wrong, but a turn takes longer than the log's server keeps a connection
//     covered         as the first, but another app comes to the front and this one runs on
//     many, redraws   Compose's list makes every row, or a change draws them all
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

const asked = process.argv.slice(2).join(' ')
const file = process.env.PHONE_STATE
const { tablet = false, duo = false, fault } = JSON.parse(process.env.PHONE_IS)
const s = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { screen: null, tab: 'Orchestrator', typed: '', focus: false, top: 0, made: 0, turned: false, swipes: 0, changes: 0 }
const note = (what, detail) => fetch(`http://127.0.0.1:${process.env.LOCAL_PORT}/note`, { method: 'POST', body: JSON.stringify({ what, ...detail }) })

const [w, h] = duo ? [669, 951] : tablet !== s.turned ? [800, 1280].sort((a, b) => tablet && !s.turned ? a - b : b - a) : s.turned ? [914, 411] : [411, 914]
const docked = () => tablet || s.turned
/// Where a list of 600 rows is: the window, or beside Home's list the second column.
const listBox = () => duo ? [300, 60, 669, 951] : tablet ? [392, 80, 800, 1280] : [0, 80, w, h - 80]
const tabs = () => note('parts: tabs', { selected: s.tab, docked: docked(), made: s.made, room: docked() ? null : { x: 0, y: 0, width: w, height: h - 80 }, home: 'Orchestrator', board: 'Board' })
const rows = async () => {
  s.changes += 3
  const native = s.screen === 'rows-native'
  await note('parts: rows', {
    kit: native ? 'native' : 'list', tickets: 600, mounted: 60, mostMounted: native && fault === 'many' ? 600 : 90, deepest: 20 + s.swipes * 20, changes: s.changes,
    mostDrawn: native && fault === 'redraws' ? 90 : 1, leastDrawn: 1, firstRowMs: 40, changeMs: 2, longestFrameMs: 30,
  })
}
const pane = () => docked() ? [w - 340, 0, w, h] : [0, 0, w, h - 80]
const BAR = 48
const MOVES = { moved: 7, pixel: 1, two: 2 }
const box = () => { const [a, , c, e] = pane(), d = docked() && fault !== 'under' ? e - BAR : e; return [a + 10, d - 50, c - 60, d - 10] }
const shown = () => s.screen === 'tabs' && (docked() || s.tab === 'Orchestrator' || fault === 'over')
const labels = () => s.screen !== 'tabs' ? {} : docked() ? { Board: [4, 80, 68, 130] } : { Orchestrator: [0, h - 30, 80, h - 10], Board: [160, h - 30, 240, h - 10] }
/// Docked, the thread starts at its questions, each a line beside Needs you and a card beside the Board. Four swipes pass them.
const asking = () => docked() && (s.top < 1400 || fault === 'asking')
/// How far down the thread's line `i` is.
const down = i => i * 40 + s.top % 90 + (i === 1 && s.uneven ? 1 : 0)
const question = () => s.tab === 'Needs' ? 'ov-1 asks: Approve?' : 'ov-1 asks'
const node = (id, text, [a, b, c, d], focused = false) => `<node text="${text}" resource-id="${id}" package="dev.farcooler.spike.test" focused="${focused}" bounds="[${a},${b}][${c},${d}]" />`

const [, link, running] = /am start .*:\/\/([\w-]+)(\?run=1)?'/.exec(asked) ?? []
const tap = /input tap (\d+) (\d+)$/.exec(asked)?.slice(1).map(Number)
const swipe = /input swipe (\d+) (\d+) \d+ (\d+) /.exec(asked)?.slice(1).map(Number)
const side = /user_rotation (\d)$/.exec(asked)?.[1]
const hit = ([a, b, c, d]) => tap[0] >= a && tap[0] <= c && tap[1] >= b && tap[1] <= d
if (link) {
  Object.assign(s, { screen: link, tab: tablet ? 'Needs' : 'Orchestrator', typed: '', focus: false, top: 0, made: 1, swipes: 0, changes: 0, away: false, dead: false, running: !!running })
  if (link === 'tabs') await tabs()
  else if (running) await rows()
} else if (side !== undefined) {
  if (fault === 'slow' && side === '1') await new Promise(done => setTimeout(done, 6000))
  const was = s.turned
  s.turned = side === '1'
  if (was !== s.turned && s.screen === 'tabs') {
    if (fault === 'remade') { s.made++; s.typed = '' }
    if (fault === 'crashed') Object.assign(s, { away: true, dead: true })
    else if (fault === 'covered') s.away = true
    else await tabs()
  }
} else if (tap) {
  s.focus = shown() && hit(box()) && !(docked() && tap[1] >= h - BAR)
  const to = Object.entries(labels()).find(([, at]) => hit(at))?.[0]
  if (to) {
    if (to === (docked() ? 'Board' : 'Orchestrator') && MOVES[fault]) s.top += MOVES[fault]
    if (to === (docked() ? 'Board' : 'Orchestrator') && fault === 'uneven') s.uneven = 1
    if (to === 'Orchestrator' && fault === 'forgot') s.typed = ''
    s.tab = to
    await tabs()
  }
} else if (swipe) {
  const [x, from, to] = swipe, [a, b, c, d] = listBox()
  if (s.screen === 'tabs') { if (fault !== 'stuck') s.top += to - from }
  else if (fault !== 'still' && x > a && x < c && from > b && from < d) s.swipes++
} else if (asked.includes('input text ') && s.focus) s.typed = asked.split('input text ')[1].replaceAll('%s', ' ')
else if (asked.includes('pidof ')) console.log(s.dead ? '' : '4242')
else if (asked.includes('logcat -b crash -d')) console.log(s.dead ? `FATAL EXCEPTION: main
Process: dev.farcooler.spike.test, PID: 4242
java.lang.IllegalStateException: [RNScreens] No selected tab present
\tat com.swmansion.rnscreens.gamma.tabs.container.TabsContainer.getSelectedTab(TabsContainer.kt:105)
\tat com.swmansion.rnscreens.gamma.tabs.container.TabsContainer.onMenuItemSelected(TabsContainer.kt:629)` : '')
else if (asked.includes('mCurrentFocus')) console.log(`  mCurrentFocus=Window{1 u0 ${s.away ? 'com.android.launcher3/.Launcher' : 'dev.farcooler.spike.test/.MainActivity'}}`)
else if (asked.includes('dumpsys input_method')) console.log('  mInputShown=false')
else if (asked.includes('dumpsys gfxinfo') && !asked.endsWith('reset')) {
  await rows()
  console.log('Total frames rendered: 400\nJanky frames: 8 (2.00%)\n90th percentile: 12ms\n99th percentile: 21ms')
} else if (asked.includes('wm size')) console.log(`Physical size: ${w}x${h}`)
else if (asked.includes('uiautomator dump') && s.running && s.screen?.startsWith('rows-')) console.log('ERROR: could not get idle state.')
else if (asked.includes('cat /sdcard/fc-ui.xml') && s.screen?.startsWith('rows-')) {
  if (!s.running) process.stdout.write(`<hierarchy>${node('rows-box', '', listBox())}</hierarchy>`)
} else if (asked.includes('cat /sdcard/fc-ui.xml')) {
  const at = pane()
  if (s.away) { process.stdout.write(`<hierarchy><node text="Clock" resource-id="" package="com.android.launcher3" bounds="[0,0][90,90]" /></hierarchy>`); process.exit() }
  process.stdout.write(`<hierarchy>${shown() ? node('g-pane', '', at) + node('pane-box', s.typed || 'Message the orchestrator', box(), s.focus) + node('pane-thread', '', [at[0], 50, at[2], box()[1]]) + [0, 1, 2].map(i => node('', i === 2 && asking() ? question() : `line &amp; ${i}`, [at[0] + 5, 100 + down(i), at[2] - 5, 130 + down(i)])).join('') : ''}${
    node('', 'Board', [10, 10, 100, 40])}${Object.entries(labels()).map(([text, box]) => node(docked() ? `nav-${text}` : '', docked() ? '' : text, box)).join('')}</hierarchy>`)
} else if (asked.includes('screencap')) process.stdout.write('a picture')
writeFileSync(file, JSON.stringify(s))
