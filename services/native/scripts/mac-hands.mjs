// The Mac app tried with a Mac's hands (ov-2306): part of scripts/mac-shoot.mjs's `open`, on the same build and
// stand-in data. ov-2263's right-click menus, paste, drop and selectable words, and the keys of docs/mac-app.md that
// the app has, by real presses (mac-window.swift).
//
// Each check has a name, and one that doesn't work fails the run by it. One that fails doesn't stop the rest. All of
// it has `hands` seconds, after which what is left fails as not tried, so it can't add more than four minutes.
// Each starts from a screen that is known (ov-2323): the Board's list, or the chat, as the check before left it, or else the
// app opened anew. So one that fails leaves nothing for the next to fail over. One that needs what another has just shown not to
// work isn't tried, and isn't counted.
// One that fails says what was on show, what had the keyboard and which commands the app was given since it began.
//
// In the output folder: hands-<what>.png, of each menu, paste, the dropped files and the copied word, and
// hands-failed-<n>.png of each check that failed.
//
// Not pressed, as the app has no command for them yet: the rest of docs/mac-app.md's table (⌘N, ⌘T, ⌥⌘S and so on).

import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

/// Virtual key codes, of a US keyboard.
export const CODES = { a: 0, z: 6, x: 7, c: 8, f: 3, v: 9, w: 13, o: 31, k: 40, j: 38, ',': 43, '[': 33, 1: 18, 2: 19, 3: 20, 4: 21, 5: 23,
  return: 36, escape: 53, delete: 51, down: 125, up: 126 }
const MODS = { '⌘': 'command', '⌃': 'control', '⌥': 'option', '⇧': 'shift' }
/// One black point.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const FILE = 'hands-dropped.txt', OVER = 'hands-dropped-on-the-chat.txt'
/// How much of the window's top its bars may have.
const HEAD = 60
/// Narrower than this has one column (docs/mac-app.md).
const TWO = 760
const TEXT = 'Pasted by the Mac run'
/// The window's words that change by the minute.
const AGES = /\b\d+\s?[smhd]\b/g

export const WORDS = 'the message box'

export async function hands({ launch, ask, call, until, sleep, fail, out, seconds }) {
  const deadline = Date.now() + seconds.hands * 1000
  let pid = 0, notes = async () => [], failures = 0
  /// The width the window was given, whether the last check failed, why there is no going on, and what failed.
  let wide = 0, broken = true, lost = false
  const failed = new Set()

  // What the window holds, and finding in it.
  const read = () => ask('read', pid)
  const id = (name, held = read()) => held.find(line => line.words.includes(name))
  const named = () => read().find(line => line.role === 'AXWindow')?.words ?? []
  const middle = ({ frame: [x, y, w, h] }) => [Math.round(x + w / 2), Math.round(y + h / 2)]
  const press = (kind, at) => ask('mouse', pid, kind, ...(Array.isArray(at) ? at : middle(at)))
  /// `chord` as docs/mac-app.md writes it: ⌃⌘1, ⇧return.
  const key = (chord, times = 1) => {
    const mods = [...chord].filter(mark => MODS[mark])
    const name = chord.slice(mods.length)
    for (let i = 0; i < times; i++) ask('key', pid, CODES[name], ...mods.map(mark => MODS[mark]))
  }
  const clipboard = () => ask('pasteboard', 'read')[0].text
  const picture = async what => {
    await sleep(seconds.settle)
    const [x, y, w, h] = read().find(line => line.role === 'AXWindow').frame
    // The screen under the window, not the window alone: a menu is a window of its own.
    call('screencapture', ['-x', `-R${x},${y},${w},${h}`, join(out, `hands-${what}.png`)])
  }
  /// Waits for `look` to be true of the window, and says what didn't happen.
  const expect = async (what, look) => {
    const found = await until(seconds.hand, look)
    if (!found) throw new Error(typeof what === 'function' ? what() : what)
    return found
  }
  /// The commands the app was given, after its first `from` notes.
  const heard = async from => (await notes()).slice(from).filter(note => note.what === 'key: pressed').map(note => note.id)
  /// What a person would see and could tell, for a check that failed.
  const saw = async from => {
    const said = []
    const add = async (what, look) => { try { said.push(`${what} ${await look()}`) } catch (error) { said.push(`${what} unknown (${error.message})`) } }
    await add('the window is', () => named().filter(name => name !== 'SceneWindow').join(', ') || 'unnamed')
    await add('the keyboard is on', () => ask('focus', pid)[0].text)
    await add('the app was given', async () => (await heard(from)).join(', ') || 'no command')
    await add('on show are', () => read().flatMap(line => line.words.filter(word => /^(board-list|palette-field|pane-box|ticket-box|nothing-opened)$/.test(word))).join(', ') || 'none of the parts looked for')
    return said.join('; ')
  }
  /// `ready` brings the app to where the check starts. `after` is the check whose failure leaves nothing to try here.
  const stepFrom = ready => async (name, run, after) => {
    if (Date.now() >= deadline) return fail(`hands: ${name}: not tried, as the ${seconds.hands} s for these were over`)
    const why = lost ? 'the app could not be brought back' : failed.has(after) ? `“${after}” does not work` : null
    if (why) return console.log(`hands: ${name}: not tried, as ${why}`)
    let from = 0
    try {
      try {
        await ready()
      } catch (error) {
        lost = true
        throw new Error(`${error.message}, where this starts. The checks after it were not tried`)
      }
      from = (await notes()).length
      await run()
      console.log(`hands: ${name}: works`)
    } catch (error) {
      broken = true
      failed.add(name)
      fail(`hands: ${name}: ${error.message} [${await saw(from)}]`)
      try { await picture(`failed-${++failures}`) } catch {}
    }
  }
  const start = async (screen, width) => {
    const app = await launch(screen, '-fcSpaces', '1')
    pid = app.pid
    notes = app.notes
    ask('size', pid, width, 832)
    wide = width
    await sleep(seconds.settle)
    broken = false
  }
  /// The Board's list with nothing over it.
  const onBoard = width => async () => {
    const there = () => { const held = read(); return named().includes('Board') && !!id('board-list', held) && !id('palette-field', held) && (width >= TWO || !id('ticket-box', held)) }
    if (!broken) {
      if (wide !== width) {
        ask('size', pid, width, 832)
        wide = width
        await sleep(seconds.settle)
      }
      if (there()) return
      // Where a check that works ended, as in Settings.
      key('⌃⌘2')
      if (await until(seconds.hand, there)) return
    }
    await start('board', width)
    await expect('the Board did not come up', there)
  }
  const onChat = async () => {
    const there = () => { const held = read(); return named().includes('Orchestrator') && !!id('pane-box', held) && !id('palette-field', held) }
    if (!broken && there()) return
    await start('orchestrator', 1280)
    await expect('the chat did not come up', there)
  }

  // Lists, menus and the keys that go about.

  /// The rows of the Board's list, from the top. A row's identifier has its ticket's id. Its words have its title and age
  /// alone: a Mac's rows don't show the key, which this once looked for and so never found a row (ov-2311).
  const rows = () => {
    const held = read(), list = id('board-list', held)
    if (!list) return []
    const [x, y, w, h] = list.frame
    const inside = held.filter(line => {
      const [left, top] = middle(line)
      return line !== list && ticketOf(line) && left > x && left < x + w && top > y && top < y + h
    }).sort((a, b) => a.frame[1] - b.frame[1])
    return inside.filter((line, i) => !i || line.frame[1] >= inside[i - 1].frame[1] + inside[i - 1].frame[3])
  }
  const ticketOf = line => line.words.map(word => /^ticket:t-(\d+)$/.exec(word)?.[1]).find(Boolean)
  const keyOf = row => `ov-${ticketOf(row)}`
  const noRow = () => {
    const held = read(), list = id('board-list', held)
    const buttons = held.filter(line => line.role === 'AXButton').slice(0, 5).map(line => line.words.join(' '))
    return `there is no row in the Board’s list: ${list ? `it is at ${list.frame?.join(', ')}` : 'there is no list'}, and the first buttons are ${buttons.join('; ') || 'none'}`
  }
  /// Where what was opened starts: past the list, or in one column at the window's side.
  const edgeOf = held => {
    const list = id('board-list', held), wide = held.find(line => line.role === 'AXWindow')?.frame?.[2] ?? 0
    return list && wide >= TWO ? list.frame[0] + list.frame[2] - 1 : 0
  }
  /// What is to the right of the list: what was opened from it. Empty with nothing opened.
  const beside = () => {
    const held = read(), list = id('board-list', held)
    if (!list) return ''
    const edge = edgeOf(held)
    const words = held.filter(line => line.role !== 'AXWindow' && line.frame?.[0] >= edge).flatMap(line => line.words)
    return words.includes('nothing-opened') ? '' : words.map(word => word.replaceAll(AGES, '')).sort().join('|')
  }
  /// The read-only words of a page: a text view that is no message box.
  /// On show: a click on what is scrolled away, or is behind the message box, is a click on something else.
  const readOnly = () => {
    const held = read(), edge = edgeOf(held), [left, top, across, down] = held.find(line => line.role === 'AXWindow')?.frame ?? [0, 0, 0, 0]
    const foot = Math.min(top + down, id('ticket-box', held)?.frame?.[1] ?? Infinity, id('pane-box', held)?.frame?.[1] ?? Infinity)
    return held.find(line => {
      if (line.role !== 'AXTextArea' || !(line.frame?.[0] >= edge) || line.frame[2] <= 20 || line.words.some(word => word.endsWith('-box'))) return false
      const [x, y] = middle(line)
      return x > left && x < left + across && y > top + HEAD && y < foot
    })
  }
  /// In one column. A list under a page may still say it is there, so a page is known by its own message box.
  const pageUp = () => !!id('ticket-box')
  const listUp = () => !pageUp() && rows().length > 0
  const paletteUp = () => !!id('palette-field')
  const menuItems = () => ask('menu', pid)
  const openMenu = async (kind, file) => {
    const [row] = await expect(noRow, () => rows().length && rows())
    press(kind, row)
    await sleep(seconds.settle)
    await picture(file)
    const items = await expect(`no menu came up on ${row.words.join(' ')}, at ${middle(row).join(', ')}`, () => { const found = menuItems(); return found.length && found })
    for (const title of ['Copy Key', 'Copy Title']) if (!items.some(item => item.title === title)) throw new Error(`the menu has no ${title}: ${items.map(item => item.title).join(', ')}`)
    return { row, items }
  }
  /// A row's menu, by each of the two clicks, and what it copies.
  const rowMenus = async (step, where) => {
    await step(`a right-click opens a row’s menu${where}`, async () => {
      const { row, items } = await openMenu('right', `right-click-menu${where && '-narrow'}`)
      ask('pasteboard', 'text', 'nothing copied')
      press('left', items.find(item => item.title === 'Copy Key'))
      await expect(() => `Copy Key copied “${clipboard()}”, not ${keyOf(row)}`, () => clipboard() === keyOf(row))
    })
    await step(`a control-click opens a row’s menu${where}`, async () => {
      await openMenu('control', `control-click-menu${where && '-narrow'}`)
      key('escape')
      await expect('Escape did not close the menu', () => !menuItems().length)
    })
  }
  /// An arrow, and what is beside the list once it has come.
  const arrow = async chord => { key(chord); await sleep(seconds.settle); return beside() }
  const windowIs = name => expect(`the window is named ${named().join(', ')}, not ${name}`, () => named().includes(name))
  const shown = async (chord, workspace) => {
    const from = (await notes()).length, was = named()
    key(chord)
    const moved = () => { const now = named(); return now.join() === was.join() ? '' : `, and the window went from ${was.at(-1)} to ${now.at(-1)}` }
    // ⌘O's is there to tell by: it works, so if it is dimmed too, that says nothing.
    const menu = () => {
      try {
        const found = ask('commands', pid).filter(item => /^((Next|Previous) Workspace|Open Workspace…)$/.test(item.title)).map(item => `${item.title} ${item.key || 'with no key'}${item.enabled ? '' : ', dimmed'}`)
        return found.join('; ') || 'neither Next nor Previous Workspace'
      } catch (error) { return `what could not be read (${error.message})` }
    }
    await expect(() => `${chord} did not ask for the workspace ${workspace}${moved()}: the menu bar has ${menu()}`, async () => (await notes()).slice(from).some(note => note.what === 'workspace: shown' && note.id === workspace))
  }

  try {
    // One column first: there Return opens a page over the list.
    let step = stepFrom(onBoard(700))
    await rowMenus(step, ', in one column')
    const opens = '↓ and Return open a row'
    const openRow = async () => {
      await expect(noRow, () => rows().length)
      // There and back, so that it is the same row each time, and never the last.
      key('down')
      key('up')
      key('return')
      await expect('no ticket opened over the list', pageUp)
      // The page comes in from the side, and what is clicked has to be still.
      await sleep(seconds.settle)
    }
    await step(opens, openRow)
    for (const chord of ['escape', '⌘[']) for (const reading of [false, true]) {
      const name = chord === 'escape' ? 'Escape' : chord
      await step(`${name} goes back to the list${reading ? ', after clicking read-only text' : ''}`, async () => {
        await openRow()
        let clicked = ''
        if (reading) {
          const text = await expect('the page has no read-only text on show', readOnly)
          press('left', text)
          await sleep(seconds.settle)
          clicked = `, after a click on “${text.words.at(-1).slice(0, 60)}” at ${middle(text).join(', ')}`
        }
        key(chord)
        await expect(() => `the list did not come back${clicked}`, () => listUp() && named().includes('Board'))
      }, opens)
    }

    step = stepFrom(onBoard(1280))
    await rowMenus(step, '')
    await step('↓ and ↑ show each row beside the list', async () => {
      await arrow('down')
      const first = await expect('↓ showed nothing beside the list', beside)
      await arrow('down')
      await expect('a second ↓ showed the same', () => beside() && beside() !== first)
      key('up')
      await expect('↑ did not go back to the row before', () => beside() === first)
    })
    await step('arrows and Return after clicking read-only text', async () => {
      const before = await arrow('down')
      await arrow('down')
      const here = await expect('↓ showed nothing beside the list', () => beside() !== before && beside())
      // Another row, by the pointer: Return then goes back to the one the arrows are on.
      const near = await expect(noRow, () => rows().length && rows().slice(0, 2))
      for (const row of near) {
        press('left', row)
        await sleep(seconds.settle)
        if (beside() !== here) break
      }
      await expect(() => `a click did not show another row: ${near.map(row => `${row.words.join(' ')} at ${middle(row).join(', ')}`).join('; ')} left “${beside().slice(0, 120)}” beside the list`, () => beside() && beside() !== here)
      press('left', await expect('what is beside the list has no read-only text', readOnly))
      key('return')
      await expect('Return did not open the row the arrows are on', () => beside() === here)
      press('left', await expect('what is beside the list has no read-only text', readOnly))
      key('up')
      await expect('↑ did nothing', () => beside() && beside() !== here)
    })
    await step('⌘K opens the palette and Escape closes it', async () => {
      const text = readOnly()
      if (text) press('left', text)
      key('⌘k')
      await expect('⌘K opened no palette', paletteUp)
      key('escape')
      await expect('Escape did not close the palette', () => !paletteUp())
    })
    await step('⌃⌘1 to ⌃⌘4 go to the lists', async () => {
      for (const [chord, name] of [['⌃⌘1', 'Needs you'], ['⌃⌘3', 'Landings'], ['⌃⌘4', 'Home'], ['⌃⌘2', 'Board']]) {
        key(chord)
        await windowIs(name)
      }
    })
    await step('↓, ↑ and Return in the palette', async () => {
      key('⌘k')
      const field = await expect('⌘K opened no palette', () => id('palette-field'))
      const [x, y, w] = field.frame
      const entries = read().filter(line => line.role === 'AXButton' && line.frame[1] > y && line.frame[0] >= x - 2 && line.frame[0] < x + w)
        .sort((a, b) => a.frame[1] - b.frame[1])
      const at = entries.findIndex(line => line.words.some(word => /^Home\b/.test(word)))
      if (at < 1) throw new Error(`the palette has no Home below its first entry: ${entries.map(line => line.words.at(-1)).join(', ')}`)
      key('down', at)
      key('up')
      key('down')
      key('return')
      await windowIs('Home')
    })
    await step('⌘, opens Settings and ⌘[ goes back', async () => {
      const account = () => read().some(line => line.words.some(word => /^account-|^Sign In$|^Use Your Passkey$/.test(word)))
      key('⌘,')
      await expect('⌘, showed no account', account)
      key('⌘[')
      await expect('⌘[ did not leave the account', () => !account())
    })
    await step('⌃⌘5 opens the Plan', async () => {
      // The row in Home's list says Plan too, so it is counted.
      const plans = () => read().filter(line => line.words.some(word => /^Plan$|^plan-row-/.test(word))).length
      const before = plans()
      key('⌃⌘5')
      await expect('⌃⌘5 showed no Plan', () => plans() > before)
    })
    await step('⌘F searches the Board', async () => {
      key('⌘f')
      await windowIs('Board')
      await sleep(seconds.settle)
      ask('pasteboard', 'text', 'zzfind')
      key('⌘v')
      await expect('what was pasted after ⌘F is in no search field', () => read().some(line => line.words.includes('zzfind')))
      key('⌘a')
      key('delete')
      key('escape')
    })
    await step('⌘O lists the workspaces', async () => {
      key('⌘o')
      await expect('⌘O opened no list of workspaces', () => paletteUp() && read().some(line => line.words.some(word => /^Second\b/.test(word))))
      key('escape')
      await expect('Escape did not close it', () => !paletteUp())
    })
    await step('⌘1 to ⌘9 open a workspace', async () => {
      await shown('⌘1', 'w2')
      await shown('⌘3', 'w3')
    })
    // The system's tab bar has these two as well, and had them first (ov-2323).
    await step('⌃⌘↓ goes to the next workspace', () => shown('⌃⌘down', 'w3'))
    await step('⌃⌘↑ goes to the previous workspace', () => shown('⌃⌘up', 'w2'))
    await step('⌘W closes the window', async () => {
      key('⌘w')
      await expect('the window is still there', () => ask('windows', pid)[0].count === 0)
    })
  } catch (error) {
    fail(`hands: the Board: ${error.message}`)
  }

  // The message box, and the words over it.

  const box = () => id('pane-box')
  // Its value alone: its words have its label too.
  const written = () => box()?.value ?? ''
  const lines = () => written().split('\n').length
  const waiting = () => read().flatMap(line => line.words.filter(word => /^Remove /.test(word)))
  const focus = async () => press('left', await expect(`there is no ${WORDS}`, box))
  /// The box has the keys where a letter typed goes into it.
  const types = async () => {
    const before = written().split('x').length
    key('x')
    return until(seconds.hand, () => written().split('x').length > before)
  }
  /// A paragraph of the conversation, on show over the box.
  const said = () => {
    const held = read(), under = id('pane-box', held)?.frame[1] ?? 0
    return held.filter(line => line.role === 'AXTextArea' && !line.words.includes('pane-box') && line.frame?.[1] > 60 && line.frame[1] + line.frame[3] < under && line.words.some(word => word.length > 10)).at(-1)
  }

  try {
    broken = true
    lost = false
    const step = stepFrom(onChat), pastes = 'text pastes into a message'
    /// The words that were pasted, which a check before may have sent, or the app opened anew may have left out.
    const withText = async () => {
      await focus()
      if (written().includes(TEXT)) return
      ask('pasteboard', 'text', TEXT)
      key('⌘v')
      await expect(`the box holds “${written()}”`, () => written().includes(TEXT))
    }
    await step(pastes, async () => {
      await focus()
      ask('pasteboard', 'text', TEXT)
      key('⌘v')
      await picture('pasted-text')
      await expect(`the box holds “${written()}”`, () => written().includes(TEXT))
    })
    await step('⌘A, ⌘X, ⌘V and ⌘Z edit a message', async () => {
      await withText()
      key('⌘a')
      key('⌘x')
      await expect('⌘A and ⌘X left the words in the box', () => !written().includes(TEXT) && clipboard().includes(TEXT))
      key('⌘v')
      await expect('⌘V did not put them back', () => written().includes(TEXT))
      key('⌘z')
      await expect('⌘Z did not take the paste back', () => !written().includes(TEXT))
      key('⌘v')
      await expect('⌘V did not paste a second time', () => written().includes(TEXT))
    }, pastes)
    await step('⇧Return and ⌥Return make a new line', async () => {
      await withText()
      for (const chord of ['⇧return', '⌥return']) {
        const before = lines()
        key(chord)
        await expect(`${chord} made no new line`, () => lines() > before && written().includes(TEXT))
      }
    }, pastes)
    await step('a picture pastes into a message', async () => {
      const file = join(out, 'hands-pasted-source.png')
      writeFileSync(file, Buffer.from(PNG, 'base64'))
      await focus()
      const before = waiting().length
      ask('pasteboard', 'picture', file)
      key('⌘v')
      await sleep(seconds.settle)
      await picture('pasted-picture')
      await expect('nothing waits beside the message', () => waiting().length === before + 1)
    })
    const dropped = async (name, shot, at) => {
      const file = join(out, name)
      writeFileSync(file, 'Dropped by the Mac run\n')
      const target = await expect(`there is no ${WORDS}`, box)
      try {
        ask('drop', pid, file, ...at(target))
      } finally {
        await picture(shot)
      }
      await expect(() => `the file does not wait beside the message: ${waiting().join(', ') || 'nothing does'}`, () => waiting().some(word => word.includes(name)))
      if (written().includes(name)) throw new Error('the file’s name was written into the box')
    }
    await step('a dropped file is attached to a message', () => dropped(FILE, 'dropped-file', middle))
    // Over the conversation, well clear of the box and of what waits beside it.
    await step('a file dropped on the chat is attached', () => dropped(OVER, 'dropped-on-chat', target => [middle(target)[0], middle(target)[1] - 300]))
    await step('Return sends a message', async () => {
      await withText()
      key('return')
      await expect(`the box still holds “${written()}”`, () => !written().includes(TEXT))
    }, pastes)
    await step('Escape leaves the message box', async () => {
      await focus()
      key('escape')
      await sleep(seconds.settle)
      if (await types()) throw new Error('what is typed still goes into the box')
    })
    await step('⌘J leaves the chat and comes back to its box', async () => {
      await focus()
      key('⌘j')
      await expect('⌘J did not leave the chat', () => !named().includes('Orchestrator'))
      key('⌘j')
      await windowIs('Orchestrator')
      await sleep(seconds.settle)
      if (!await types()) throw new Error('the box does not have the keys')
    })
    await step('a selected word is copied', async () => {
      const paragraph = await expect('the conversation has no read-only text', said)
      ask('pasteboard', 'text', 'nothing copied')
      const [x, y] = paragraph.frame
      press('double', [x + 12, y + 8])
      key('⌘c')
      await picture('copied-word')
      await expect(`⌘C copied “${clipboard()}”`, () => /^\S+$/.test(clipboard()) && paragraph.words.some(word => word.includes(clipboard())))
    })
    await step('Escape and ⌘ keys after clicking read-only text', async () => {
      press('left', await expect('the conversation has no read-only text', said))
      key('⌘k')
      await expect('⌘K opened no palette', paletteUp)
      key('escape')
      await expect('Escape did not close the palette', () => !paletteUp())
      press('left', await expect('the conversation has no read-only text', said))
      key('⌘j')
      await sleep(seconds.settle)
      if (!await types()) throw new Error('⌘J did not put the keys in the message box')
    })
  } catch (error) {
    fail(`hands: the chat: ${error.message}`)
  }
}
