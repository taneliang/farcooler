// The Mac run's hands (ov-2306, scripts/mac-hands.mjs), against a made-up app that answers as docs/mac-app.md says.
// It says that the checks pass an app that does each thing and name the one that doesn't, and nothing about macOS:
// native.yml's `mac` job is the real one.

import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, mock, test } from 'node:test'

import { CODES, hands } from '../scripts/mac-hands.mjs'
import { SECONDS } from '../scripts/mac-shoot.mjs'

const out = mkdtempSync(join(process.env.FARCOOLER_SCRATCH ?? tmpdir(), 'fc-hands-'))
after(() => rmSync(out, { recursive: true, force: true }))

const NAMES = Object.fromEntries(Object.entries(CODES).map(([name, code]) => [code, name]))
const MODS = { command: '⌘', control: '⌃', option: '⌥', shift: '⇧' }
const idOf = key => key.replace('ov-', 'ticket:t-')
const LISTS = ['Needs you', 'Board', 'Landings', 'Home']
const KEYS = ['ov-1960', 'ov-1959', 'ov-1958', 'ov-1957', 'ov-1956', 'ov-1955']
const WORKSPACES = { '⌘1': 'w2', '⌘3': 'w3', '⌃⌘]': 'w3', '⌃⌘[': 'w2' }

/// `dead`: what does nothing, by a chord, or `right`, `control`, `drop`, `drop-on-chat` or `double`; `rows`: a Board with none;
/// `too-far`: ⌘[ goes to the chat; `too-far-beside`: from two columns alone, where Escape is no command, as in run 53101244585;
/// `eaten`: read-only words keep Escape; `tabs`: ⌃⌘] is the tab bar's;
/// `held`: a control-click presses the row too, which opens as the menu closes (run 53076514347).
function mac(dead = []) {
  let s
  const notes = [], taken = []
  const fresh = screen => ({ chat: screen === 'orchestrator', list: 'Board', width: 1280, opened: null, cursor: null, seen: null, page: null, palette: null, menu: null, held: null, focus: null, text: '', search: '', files: [], undo: [], clipboard: '', open: true })
  const line = (role, frame, ...words) => ({ role, frame, words })
  const entries = () => s.palette.spaces ? ['Second', 'Third'] : ['Chat', 'Needs you', 'Board', 'Landings', 'Home, ⌃⌘4', 'Settings…', 'Second']
  const covered = () => s.width < 760 && (s.opened !== null || s.page !== null)
  function held() {
    const lines = [line('AXWindow', [0, 0, s.width, 832], 'SceneWindow', s.chat ? 'Orchestrator' : s.list)]
    if (s.palette) {
      lines.push(line('AXTextField', [400, 100, 400, 40], 'palette-field'))
      entries().forEach((label, i) => lines.push(line('AXButton', [400, 150 + 30 * i, 400, 30], label)))
    }
    if (s.chat) {
      lines.push(line('AXTextArea', [400, 300, 600, 30], 'A paragraph of the thread'), { ...line('AXTextArea', [400, 700, 600, 40], 'pane-box', ...s.text ? [s.text] : [], 'Message the orchestrator'), value: s.text })
      s.files.forEach((file, i) => lines.push(line('AXButton', [400, 640 - 30 * i, 100, 20], `Remove ${file}`)))
      return lines
    }
    if (s.list === 'Board' && !covered()) {
      lines.push(line('AXScrollArea', [0, 50, 300, 700], 'board-list'))
      // As the real one says it (run 53039056040): no key among its words.
      if (!dead.includes('rows')) KEYS.forEach((key, i) => lines.push(line('AXButton', [10, 100 + 60 * i, 280, 50], idOf(key), 'A ticket, 3h')))
    }
    if (s.search) lines.push(line('AXTextField', [10, 10, 200, 20], s.search))
    const x = s.width < 760 ? 10 : 310
    if (s.page === 'account') lines.push(line('AXButton', [x, 100, 300, 40], 'account-sign-in'))
    else if (s.page === 'plan') lines.push(line('AXStaticText', [x, 60, 300, 20], 'Plan'))
    else if (s.opened !== null) lines.push(line('AXTextArea', [x, 700, 300, 40], 'ticket-box'), line('AXTextArea', [x, 100, 300, 30], `The title of ${KEYS[s.opened]}`))
    else if (s.width >= 760) lines.push(line('AXGroup', [x, 100, 300, 30], 'nothing-opened'))
    return lines
  }
  const hit = (x, y) => held().filter(({ role, frame: [l, t, w, h] }) => role !== 'AXWindow' && role !== 'AXScrollArea' && x >= l && x <= l + w && y >= t && y <= t + h).at(-1)
  function click(kind, x, y) {
    if (s.menu !== null) {
      if (y >= 400) s.clipboard = y < 430 ? s.clipboard : KEYS[s.menu]
      s.menu = null
      return
    }
    const at = hit(x, y)
    if (!at) return
    const row = KEYS.findIndex(key => at.words[0] === idOf(key))
    if (kind === 'right' || kind === 'control') {
      if (row >= 0 && !dead.includes(kind)) s.menu = row
      if (row >= 0 && kind === 'control' && dead.includes('held')) s.held = row
      return
    }
    if (row >= 0) s.opened = row
    else if (at.words.includes('pane-box')) s.focus = 'box'
    else if (at.role === 'AXTextArea') { s.focus = 'text'; s.selected = kind === 'double' && !dead.includes('double') ? 'paragraph' : null }
  }
  function run(entry) {
    s.palette = null
    const list = LISTS.find(name => entry.startsWith(name))
    if (list) { s.list = list; s.chat = false }
  }
  /// As src/wiring/test-log.ts says it.
  function tell() {
    // Words that are closed have the keyboard no more.
    if (s.focus === 'text' && !s.chat && s.opened !== s.told) s.focus = null
    s.told = s.opened
    const opened = s.page ?? (s.opened === null ? 'nothing' : `ticket ${KEYS[s.opened]}`)
    const now = { what: 'place: shown', page: s.chat ? 'chat' : s.list.toLowerCase(), opened: s.chat ? 'nothing' : opened, columns: s.width < 760 ? 1 : 2 }
    const last = notes.findLast(note => note.what === now.what)
    if (['page', 'opened', 'columns'].some(part => last?.[part] !== now[part])) notes.push(now)
  }
  function key(chord) {
    if (dead.includes(chord)) return
    if (dead.includes('too-far-beside') && s.width >= 760 && !s.chat && !s.palette && s.menu === null && !s.page && s.opened !== null) {
      if (chord === 'escape') return
      if (chord === '⌘[') notes.push({ what: 'key: pressed', id: 'back' })
      if (chord === '⌘[') { s.chat = true; return }
    }
    if (chord === '⌃⌘]' && dead.includes('tabs')) { s.list = LISTS[LISTS.indexOf(s.list) + 1]; return }
    if (chord === 'escape' && s.focus === 'text' && !s.palette && s.menu === null && dead.includes('eaten')) { s.focus = null; return }
    if (WORKSPACES[chord]) notes.push({ what: 'key: pressed', id: `key ${chord}` })
    if (s.menu !== null) {
      if (chord === 'escape') { s.menu = null; s.opened = s.held ?? s.opened; s.held = null }
      return
    }
    if (s.palette) {
      if (chord === 'escape') s.palette = null
      else if (chord === 'down') s.palette.chosen = Math.min(entries().length - 1, s.palette.chosen + 1)
      else if (chord === 'up') s.palette.chosen = Math.max(0, s.palette.chosen - 1)
      else if (chord === 'return') run(entries()[s.palette.chosen])
      return
    }
    const box = s.focus === 'box' && s.chat
    if (chord === '⌘k') s.palette = { chosen: 0 }
    else if (chord === '⌘o') s.palette = { chosen: 0, spaces: true }
    else if (WORKSPACES[chord]) notes.push({ what: 'workspace: shown', id: WORKSPACES[chord] })
    else if (/^⌃⌘[1-4]$/.test(chord)) Object.assign(s, { list: LISTS[chord.at(-1) - 1], chat: false, page: null })
    else if (chord === '⌃⌘5') Object.assign(s, { list: 'Home', page: 'plan' })
    else if (chord === '⌘,') Object.assign(s, { list: 'Home', page: 'account' })
    else if (chord === '⌘f') Object.assign(s, { list: 'Board', page: null, focus: 'search' })
    else if (chord === '⌘[' && dead.includes('too-far')) Object.assign(s, { chat: true, opened: null, page: null })
    else if (chord === '⌘[') { if (s.page) s.page = null; else if (s.opened !== null) s.opened = null; else s.chat = true }
    else if (chord === '⌘w') s.open = false
    else if (chord === '⌘j') {
      if (s.chat && box) Object.assign(s, { chat: false, focus: null })
      else Object.assign(s, { chat: true, focus: 'box' })
    } else if (chord === '⌘v') {
      if (s.focus === 'search') s.search = s.clipboard
      else if (box && s.image) s.files.push('image.png')
      else if (box) { s.undo.push(s.text); s.text += s.clipboard }
    } else if (chord === '⌘x' && box) { s.clipboard = s.text; s.image = false; s.undo.push(s.text); s.text = '' }
    else if (chord === '⌘z' && box) s.text = s.undo.pop() ?? s.text
    else if (chord === '⌘c' && s.focus === 'text' && s.selected) s.clipboard = s.selected
    else if (chord === 'delete' && s.focus === 'search') s.search = ''
    else if (chord === 'x' && box) s.text += 'x'
    else if ((chord === '⇧return' || chord === '⌥return') && box) s.text += '\n'
    else if (chord === 'return' && box) Object.assign(s, { text: '', files: [] })
    else if (chord === 'escape') {
      if (s.focus === 'box' || s.focus === 'search') s.focus = null
      else s.opened = null
    } else if (!s.chat && s.list === 'Board' && (chord === 'down' || chord === 'up')) {
      const from = s.opened !== s.seen && s.opened !== null ? s.opened : s.cursor ?? -1
      s.seen = s.opened
      s.cursor = Math.max(0, Math.min(KEYS.length - 1, from + (chord === 'down' ? 1 : -1)))
      if (s.width >= 760) s.opened = s.cursor
    } else if (!s.chat && s.list === 'Board' && chord === 'return' && s.cursor !== null) s.opened = s.cursor
  }
  const answers = {
    size: (_, width) => { s.width = width; tell(); return [{ id: 1, width, height: 832 }] },
    read: () => held(),
    mouse: (_, kind, x, y) => { click(kind, x, y); tell(); return [{}] },
    key: (_, code, ...mods) => { key(['⌃', '⌥', '⇧', '⌘'].filter(mark => mods.some(mod => MODS[mod] === mark)).join('') + NAMES[code]); tell(); return [{}] },
    menu: () => s.menu === null ? [] : [{ title: 'Open', frame: [200, 400, 100, 20] }, { title: 'Copy Key', frame: [200, 440, 100, 20] }, { title: 'Copy Title', frame: [200, 470, 100, 20] }],
    windows: () => [{ count: s.open ? 1 : 0 }],
    focus: () => [{ text: s.focus ?? 'nothing' }],
    commands: () => [{ title: 'Open Workspace…', key: '⌘o', enabled: true }, { title: 'Next Workspace', key: '⌃⌘]', enabled: true }, { title: 'Previous Workspace', key: '⌃⌘[', enabled: false }],
    drop: (_, file, x, y) => { if (dead.includes(y < 690 ? 'drop-on-chat' : 'drop')) throw new Error('nothing took the dropped file'); s.files.push(file.split('/').at(-1)); return [{}] },
    pasteboard: (what, value) => {
      if (what !== 'read') { s.clipboard = what === 'text' ? value : ''; s.image = what === 'picture' }
      return [{ text: s.clipboard }]
    },
  }
  return {
    taken,
    launch: async screen => { s = fresh(screen); notes.length = 0; tell(); return { pid: 1, notes: async () => [...notes] } },
    ask: (what, ...args) => answers[what](...args),
    call: (command, args) => { taken.push(args.at(-1).split('/').at(-1)) },
  }
}

async function tried(app, budget = 150) {
  const failed = [], said = console.log
  console.log = () => {}
  try {
    await hands({ ...app, until: async (_, look) => look(), sleep: async () => {}, fail: text => failed.push(text), out, seconds: { chat: budget, hands: budget, hand: 0, settle: 0, note: 0 } })
  } finally {
    console.log = said
  }
  return failed
}

test('an app that does each thing passes, with a picture of each', async () => {
  const app = mac()
  assert.deepEqual(await tried(app), [])
  assert.deepEqual(app.taken, ['pasted-text', 'pasted-picture', 'dropped-file', 'dropped-on-chat', 'copied-word', 'right-click-menu-narrow', 'control-click-menu-narrow', 'right-click-menu', 'control-click-menu'].map(name => `hands-${name}.png`))
})

test('each thing that does not work fails by its name, and the rest are still tried', async () => {
  const failed = await tried(mac(['right', 'drop', 'double', '⌃⌘3', '⌘,']))
  assert.deepEqual(failed.map(text => text.split(': ')[1]), ['a dropped file is attached to a message', 'a selected word is copied', 'a right-click opens a row’s menu, in one column', 'a right-click opens a row’s menu', '⌃⌘1 to ⌃⌘4 go to the lists', '⌘, opens Settings and ⌘[ goes back'])
})

test('a control-click that opens the row as well fails by name, and not as Return', async () => {
  const failed = await tried(mac(['held']))
  assert.deepEqual(failed.map(text => text.split(' [')[0]), ['', ', in one column'].reverse().map(where => `hands: a control-click opens a row’s menu${where}: the row opened too, as the menu closed`))
})

test('a new-line key that does nothing fails, though the box has a label', async () => {
  for (const chord of ['⇧return', '⌥return']) {
    const failed = await tried(mac([chord]))
    assert.equal(failed.length, 1)
    assert.ok(failed[0].startsWith(`hands: ⇧Return and ⌥Return make a new line: ${chord} made no new line [`), failed[0])
  }
})

test('one that fails says what was there, and has a picture', async () => {
  const app = mac(['⌃⌘]', 'drop-on-chat'])
  const [drop, next, ...more] = await tried(app)
  assert.deepEqual(more, [])
  assert.equal(next, 'hands: ⌃⌘] goes to the next workspace: ⌃⌘] did not ask for the workspace w3: the menu bar has Open Workspace… ⌘o; Next Workspace ⌃⌘]; Previous Workspace ⌃⌘[, dimmed [the window is Board; the keyboard is on nothing; the app says it is on board, ticket ov-1958 opened, 2 columns; the keys: ⌃⌘] gave no command: board, ticket ov-1958 opened, 2 columns, and the same after; on show are board-list, ticket-box]')
  assert.match(drop, /^hands: a file dropped on the chat is attached: nothing took the dropped file \[the window is Orchestrator; .*pane-box\]$/)
  assert.deepEqual(app.taken.filter(name => name.includes('failed')), ['hands-failed-1.png', 'hands-failed-2.png'])
})

const names = failed => failed.map(text => text.split(': ')[1])

test('a drop that fails says which views the app was asked about', async () => {
  const app = mac(['drop-on-chat']), said = join(out, 'app-drops.log')
  writeFileSync(said, '')
  const ask = (what, ...args) => {
    if (what === 'drop') appendFileSync(said, 'other words\nfc-drop: the window asked of a held file over Row: no chat there\n')
    return app.ask(what, ...args)
  }
  const [failed, ...more] = await tried({ ...app, ask, launch: async screen => ({ ...await app.launch(screen), said }) })
  assert.deepEqual(more, [])
  assert.match(failed, /^hands: a file dropped on the chat is attached: nothing took the dropped file; the app was asked: the window asked of a held file over Row: no chat there \[/)
})

test('a check that fails leaves nothing for the next one to fail over', async () => {
  // In the run 53085987046 ⌘[ went to the chat, and the five checks after it found no list.
  assert.deepEqual(names(await tried(mac(['too-far']))), ['⌘[ goes back to the list', '⌘[ goes back to the list, after clicking read-only text', '⌘[ closes the ticket beside its list', '⌘[ closes the ticket beside its list, after clicking read-only text'])
  assert.deepEqual(names(await tried(mac(['eaten']))), ['Escape goes back to the list, after clicking read-only text', 'Escape closes the ticket beside its list, after clicking read-only text'])
  const [next, ...more] = await tried(mac(['tabs']))
  assert.deepEqual(more, [])
  assert.match(next, /^hands: ⌃⌘\] goes to the next workspace: ⌃⌘\] did not ask for the workspace w3, and the window went from Board to Landings: /)
})

/// What the app did in run 53101244585, whose own lines could not say that it was in two columns.
test('⌘[ and Escape that leave the ticket beside its list fail, with the page, what is opened and the columns before and after', async () => {
  const failed = await tried(mac(['too-far-beside']))
  assert.deepEqual(names(failed), ['Escape', 'Escape', '⌘[', '⌘['].map((chord, i) => `${chord} closes the ticket beside its list${i % 2 ? ', after clicking read-only text' : ''}`))
  assert.ok(failed[0].includes('escape gave no command: board, ticket ov-1959 opened, 2 columns, and the same after'), failed[0])
  assert.ok(failed[2].includes('⌘[ gave back: board, ticket ov-1960 opened, 2 columns → chat, nothing opened, 2 columns'), failed[2])
})

test('one that needs what has just failed is not tried, and not counted', async () => {
  assert.deepEqual(names(await tried(mac(['return']))).slice(0, 3), ['Return sends a message', '↓ and Return open a row', 'arrows and Return after clicking read-only text'])
})

test('an app that never comes up is said once for its lists and once for its chat', async () => {
  const app = mac(), { launch } = app
  const failed = await tried({ ...app, launch: async screen => ({ ...await launch(screen), pid: 1 }), ask: (what, ...args) => what === 'read' ? [] : app.ask(what, ...args) })
  assert.deepEqual(names(failed), ['text pastes into a message', 'a right-click opens a row’s menu, in one column'])
  assert.match(failed[1], /: the Board did not come up, where this starts\. The checks after it were not tried \[/)
})

test('a Board with no rows is told by what it has instead', async () => {
  const failed = await tried(mac(['rows']))
  assert.ok(failed.some(text => text.includes('a control-click opens a row’s menu: there is no row in the Board’s list: it is at 0, 50, 300, 700, and the first buttons are none')), failed.join('\n'))
})

test('what there is no time for fails as not tried', async () => {
  const failed = await tried(mac(), 0)
  assert.ok(failed.length > 20)
  for (const text of failed) assert.match(text, /: not tried, as the 0 s for these were over$/)
})

/// `app` with a clock that only what the walk does moves. The costs are a guess from run 53101244585, where 22 checks, with five that failed,
/// took 240 seconds: `slow` is how much worse a Mac may be.
async function timed(app, slow = 1) {
  const begun = Date.now()
  mock.timers.enable({ apis: ['Date'], now: begun })
  const pass = seconds => mock.timers.setTime(Date.now() + seconds * 1000)
  const failed = [], said = console.log
  console.log = () => {}
  try {
    await hands({
      launch: async (...args) => { pass(8 * slow); return app.launch(...args) },
      ask: (...args) => { pass(0.35 * slow); return app.ask(...args) },
      call: (...args) => { pass(0.5 * slow); return app.call(...args) },
      until: async (seconds, look) => { for (const end = Date.now() + seconds * 1000; ;) { const found = await look(); if (found || Date.now() >= end) return found; pass(0.5) } },
      sleep: async seconds => pass(seconds), fail: text => failed.push(text), out, seconds: SECONDS,
    })
    return { failed, took: (Date.now() - begun) / 1000 }
  } finally {
    console.log = said
    mock.timers.reset()
  }
}

test('every check is tried, whatever fails, in the time there is', async () => {
  // What failed in run 53101244585; the whole chat; and every key and every click of the lists.
  const all = ['right', 'control', 'double', 'drop', 'drop-on-chat', ...Object.values(NAMES), ...['⌘v', '⌘x', '⌘z', '⌘c', '⌘k', '⌘o', '⌘f', '⌘[', '⌘,', '⌘w', '⌘j', '⌘1', '⌃⌘1', '⌃⌘2', '⌃⌘5', '⌃⌘]', '⌃⌘[', '⇧return']]
  for (const [dead, slow] of [[[], 1.8], [['too-far-beside', '⌃⌘]', '⌃⌘['], 1.5], [all, 1]]) {
    const { failed, took } = await timed(mac(dead), slow)
    assert.deepEqual(failed.filter(text => / s for these were over|could not be brought back/.test(text)), [], `${dead}: ${took} s`)
    // The step has 25 minutes, and the pictures and the native parts took under two of them.
    assert.ok(took < 15 * 60, `${took} s`)
  }
})

test('a launch that goes wrong once is tried again, and costs no check', async () => {
  const app = mac()
  let launches = 0
  assert.deepEqual(await tried({ ...app, launch: async screen => { if (!launches++) throw new Error('the app is not running'); return app.launch(screen) } }), [])
})
