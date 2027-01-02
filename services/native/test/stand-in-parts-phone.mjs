// A stand-in for `adb` and the phone behind it, for parts-walk.test.mjs
// (ov-2088): a chat of lines over a tab bar, and two lists of 600 rows, which
// post to the local test setup what the app would. It shows that the walk can
// tell a part that works from one that doesn't, and nothing about the app.
//
//   PHONE_STATE  a file it keeps between calls
//   PHONE_IS     JSON: `tablet`; `duo`, with it, for a window of iPhone Duo's size; and `fault`, one thing wrong:
//     moved, forgot   another tab and back moves the thread, or empties the box
//     pixel, two      as moved, by one pixel, which is rounding, or by two
//     uneven          another tab and back moves one line of the thread by a pixel, which is rounding too
//     remade          a turn makes the chat again
//     over            the chat stays over the Board
//     stuck           the thread doesn't scroll
//     still           the lists take no swipe
//
// With two columns a list's page is the second, and a swipe outside it moves nothing. While its tickets change, there
// is no screen to dump.
//     crashed         a turn stops the app, as Android's tabs did (ov-2120)
//     under           the chat's box is under the system's bar, which has the tap (ov-2120)
//     slow            nothing wrong, but a turn takes longer than the log's server keeps a connection
//     covered         as the first, but another app comes to the front and this one runs on
//     jerks           a row of the conversation is drawn each time the chat slides (ov-2271)
//     low             the strip is behind the tab bar, where a press is Android's Home button's (ov-2327)
//     instant         a tap has the chat there at once, whatever the phone's animations are
//     gone, lost      adb can't reach the phone as it is turned: once, or each time
//     end             nor at the very end
//     roomless        a long press on the message box's padding brings no menu (ov-2385)
//     addressed       a picture pasted puts its address into the words
//     unsaid          nothing says that a picture couldn't be read
//     cut             only the first line of what is pasted goes in
//     many, redraws   Compose's list makes every row, or a change draws them all
import { existsSync, readFileSync, writeFileSync } from 'node:fs'

import { UNREAD } from '../scripts/parts-walk.mjs'

const asked = process.argv.slice(2).join(' ')
const file = process.env.PHONE_STATE
const { tablet = false, duo = false, fault } = JSON.parse(process.env.PHONE_IS)
const s = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { screen: null, tab: 'Orchestrator', typed: '', focus: false, top: 0, made: 0, turned: false, swipes: 0, changes: 0, moves: false, waits: 0 }
const note = (what, detail) => fetch(`http://127.0.0.1:${process.env.LOCAL_PORT}/note`, { method: 'POST', body: JSON.stringify({ what, ...detail }) })

const [w, h] = duo ? [669, 951] : tablet !== s.turned ? [800, 1280].sort((a, b) => tablet && !s.turned ? a - b : b - a) : s.turned ? [914, 411] : [411, 914]
/// The bar is our own, at the side.
const side = () => tablet || s.turned
/// Where a list of 600 rows is: the window, or beside Home's list the second column.
const listBox = () => duo ? [300, 60, 669, 951] : tablet ? [392, 80, 800, 1280] : [0, 80, w, h - 80]
const tabs = () => note('parts: tabs', { selected: s.tab, made: s.made, board: 'Board' })
const rows = async () => {
  s.changes += 3
  const native = s.screen === 'rows-native'
  await note('parts: rows', {
    kit: native ? 'native' : 'list', tickets: 600, mounted: 60, mostMounted: native && fault === 'many' ? 600 : 90, deepest: 20 + s.swipes * 20, changes: s.changes,
    mostDrawn: native && fault === 'redraws' ? 90 : 1, leastDrawn: 1, firstRowMs: 40, changeMs: 2, longestFrameMs: 30,
  })
}
/// The chat went, or came.
const slid = by => note('parts: slide', { n: 1, by, up: s.tab === 'Orchestrator', drawn: fault === 'jerks' ? 2 : 0, ...by === 'drag' || (s.moves && fault !== 'instant') ? { frames: 24, missed: 1, longestMs: 33.4, hz: 60 } : { frames: 0, missed: 0, longestMs: 0, hz: 0 }, writing: s.screen === 'slide-writing' })
const pane = () => [0, 0, w, h]
const BAR = 48
const MOVES = { moved: 7, pixel: 1, two: 2 }
const box = () => { const [a, , c, e] = pane(), d = fault === 'under' ? e : e - BAR; return [a + 10, d - 10 - 40 * Math.min(4, s.typed.split('\n').length), c - 60, d - 10] }
const field = () => { const [a, b, c, d] = box(); return [a - 10, b - 20, c, d + 10] }
const send = () => { const [, , c, d] = box(); return [c + 5, d - 40, c + 45, d] }
const PASTE = [100, 300, 200, 350]
const work = () => s.screen === 'tabs' || s.screen?.startsWith('slide')
const shown = () => work() && (s.tab === 'Orchestrator' || fault === 'over')
/// What can be pressed: the chat's way to the work, or the strip's to the chat, and the Board's tab. Each by its id, or by its words where the system's bar has it.
const labels = () => !work() ? {} : s.tab === 'Orchestrator' ? { 'to-work': [w - 90, 10, w - 10, 50], 'chat-title': [10, 10, w - 100, 50] } : { 'strip-chat': fault === 'low' ? [80, h - 45, w - 80, h - 5] : [80, h - 200, w - 80, h - 150], Board: side() ? [4, 80, 68, 130] : [160, h - 30, 240, h - 10] }
/// How far down the thread's line `i` is.
const down = i => i * 40 + s.top % 90 + (i === 1 && s.uneven ? 1 : 0)
const node = (id, text, [a, b, c, d], focused = false, inside = '', desc = '') => `<node text="${text.replaceAll('\n', '&#10;')}" content-desc="${desc}" resource-id="${id}" package="dev.farcooler.spike.test" focused="${focused}" bounds="[${a},${b}][${c},${d}]" ${inside ? `>${inside}</node>` : '/>'}`

const [, link, running] = /am start .*:\/\/([\w-]+)(\?run=1)?'/.exec(asked) ?? []
const tap = /input tap (\d+) (\d+)$/.exec(asked)?.slice(1).map(Number)
const swipe = /input swipe (\d+) (\d+) \d+ (\d+) /.exec(asked)?.slice(1).map(Number)
const turn = /user_rotation (\d)$/.exec(asked)?.[1]
const scale = /settings put global animator_duration_scale (\d)$/.exec(asked)?.[1]
const hit = ([a, b, c, d]) => tap[0] >= a && tap[0] <= c && tap[1] >= b && tap[1] <= d
if (((fault === 'gone' && !s.gone) || fault === 'lost') && turn === '1' || fault === 'end' && asked.includes('accelerometer_rotation') && s.screen === 'rows-native') {
  writeFileSync(file, JSON.stringify({ ...s, gone: true }))
  console.error("adb: device 'emulator-5560' not found")
  process.exit(1)
}
const copied = /CopyActivity --e[si] (\w+) (.*)$/.exec(asked)
const held = swipe && /input swipe (\d+ \d+) \1 /.test(asked)
if (scale) s.moves = scale === '1'
else if (copied) s.copied = { [copied[1]]: copied[1] === 'lines' ? Array.from({ length: Number(copied[2]) }, (_, i) => `line ${i + 1}`).join('\n') : copied[2].replaceAll("'", '') }
else if (held) {
  const [x, y] = swipe, [a, b, c, d] = box(), [, top] = field()
  s.menu = x > a && x < c && y < d && y > (fault === 'roomless' ? b : top)
} else if (s.menu && tap && hit(PASTE)) {
  const { file: picture, lines, words = lines } = s.copied
  s.menu = false
  if (!picture) s.typed = fault === 'cut' ? words.split('\n')[0] : words
  else if (fault === 'addressed') s.typed = `content://${picture}`
  else if (picture === 'broken.png') s.refused = true
  else s.waits++
} else if (tap && s.typed && hit(send()) && shown()) s.typed = ''
else if (link) {
  Object.assign(s, { screen: link, tab: 'Orchestrator', typed: '', waits: 0, refused: false, menu: false, focus: false, top: 0, made: 1, swipes: 0, changes: 0, away: false, dead: false, running: !!running })
  if (link === 'tabs') await tabs()
  else if (link === 'slide-writing') await note('parts: writing', {})
  else if (link === 'slide') await 0
  else if (running) await rows()
} else if (turn !== undefined) {
  if (fault === 'slow' && turn === '1') await new Promise(done => setTimeout(done, 6000))
  const was = s.turned
  s.turned = turn === '1'
  if (was !== s.turned && s.screen === 'tabs') {
    if (fault === 'remade') { s.made++; s.typed = '' }
    if (fault === 'crashed') Object.assign(s, { away: true, dead: true })
    else if (fault === 'covered') s.away = true
    else await tabs()
  }
} else if (tap) {
  s.focus = shown() && hit(box()) && tap[1] < h - BAR
  // The system's bar is over the page, so it is asked first.
  const to = Object.entries(labels()).reverse().find(([, at]) => hit(at))?.[0]
  if (to) {
    if (to === 'strip-chat') {
      if (MOVES[fault]) s.top += MOVES[fault]
      if (fault === 'uneven') s.uneven = 1
      if (fault === 'forgot') s.typed = ''
    }
    if (to === 'Board') s.behind = 'Board'
    s.tab = { 'to-work': 'Needs', 'strip-chat': 'Orchestrator' }[to] ?? to
    if (s.screen === 'tabs') await tabs()
    else await slid('tap')
  }
} else if (swipe) {
  const [x, from, to] = swipe, [a, b, c, d] = listBox()
  if (s.screen?.startsWith('slide')) {
    if (Math.abs(to - from) > h / 4) { s.tab = to < from ? 'Orchestrator' : 'Needs'; await slid('drag') }
  } else if (s.screen === 'tabs') { if (fault !== 'stuck') s.top += to - from }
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
else if (asked.includes('uiautomator dump') && !(s.windows = asked.includes('--windows')) && s.running && s.screen?.startsWith('rows-')) console.log('ERROR: could not get idle state.')
else if (asked.includes('cat /sdcard/fc-ui.xml') && s.screen?.startsWith('rows-')) {
  if (!s.running) process.stdout.write(`<hierarchy>${node('rows-box', '', listBox())}</hierarchy>`)
} else if (asked.includes('cat /sdcard/fc-ui.xml')) {
  const at = pane()
  if (s.away) { process.stdout.write(`<hierarchy><node text="Clock" resource-id="" package="com.android.launcher3" bounds="[0,0][90,90]" /></hierarchy>`); process.exit() }
  // The page behind the chat is in a dump too, and is the last tab's.
  process.stdout.write(`<hierarchy>${node('work', '', at, false, node('', `behind, ${s.behind ?? 'Needs'}`, [20, 60, 200, 90]))}${shown() ? node('chat', '', at, false, node('pane-box', s.typed || 'Message the orchestrator', box(), s.focus) + node('pane-field', '', field()) + (s.typed || s.waits ? node('pane-send', '', send()) : '') + Array.from({ length: s.waits }, () => node('', '', [0, 60, 40, 90], false, '', 'Remove picture.png')).join('') + (s.refused && fault !== 'unsaid' ? node('', UNREAD, [0, 90, 200, 99]) : '') + (s.menu && s.windows ? node('', 'Paste', PASTE) : '') + node('pane-thread', '', [at[0], 50, at[2], box()[1]]) + [0, 1, 2].map(i => node('', `line &amp; ${i}`, [at[0] + 5, 100 + down(i), at[2] - 5, 130 + down(i)])).join('')) : ''}${
    node('', 'Board', [10, 10, 100, 40])}${Object.entries(labels()).map(([text, box]) => text !== 'Board' ? node(text, '', box) : side() ? node('nav-Board', '', box) : node('', text, box)).join('')}</hierarchy>`)
} else if (asked.includes('screencap')) process.stdout.write('a picture')
writeFileSync(file, JSON.stringify(s))
