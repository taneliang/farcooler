// Workspaces beside the chat on a Mac, as the two columns of the system's split view (ov-2370, src/wiring/split-front.tsx). Run by
// mac-shoot.mjs after the lists' own columns. Each step is a picture, front-<n>-<step>.png.
//
// It fails where Workspaces can't be hidden or brought back by the system's own button and key and by our arrow, where the window narrowed
// or widened shows the wrong one of the two, where the key does anything to the chat over the lists, and where the words typed to the orchestrator, or where its chat is read, are lost on the way.

import { join } from 'node:path'

const S = 1, V = 9 // the keys' virtual codes
const TYPED = 'Kept by the Mac run'
/// A row of Workspaces, which nothing else has; what the chat always has; the arrow in its head, which only a chat alone has; and the strip under
/// the lists.
const PARTS = { workspaces: 'workspace-kitchen', chat: 'pane-box', arrow: 'to-workspaces', strip: 'strip-ask' }
/// What macOS may call its own button for the first column. Which one it is, the first run says.
export const SYSTEM = ['ToggleSidebar', 'Toggle Sidebar', 'Hide Sidebar', 'Show Sidebar', 'Sidebar']

export async function front({ launch, ask, call, until, sleep, settle, hand, fail, out }) {
  const { pid, start } = await launch('orchestrator')
  if (!start?.ok) throw new Error(`the core ${start ? `said ${start.text}` : 'never answered'}`)
  let shape, count = 0, read = null
  const on = name => ask('where', pid, name)[0].frame !== null
  const click = name => ask('click', pid, name)
  const size = (width, height) => { [shape] = ask('size', pid, width, height) }
  const key = () => ask('key', pid, S, 'control', 'command')
  const typed = () => ask('read', pid).find(({ words }) => words.includes('pane-box'))?.value ?? ''
  /// The chat's words on show, from the top.
  const lines = () => ask('texts', pid, 'pane-thread').filter(({ text, top, of }) => text.length > 12 && top >= 0 && top < of).sort((a, b) => a.top - b.top).map(({ text }) => text)
  /// `wants` is what must be on show after it, and the words typed and the place read with the chat. Each is waited for, as the system moves the columns.
  const step = async (name, act, wants) => {
    try {
      await act()
      const wrong = () => Object.entries(wants).filter(([part, want]) => on(PARTS[part]) !== want).map(([part, want]) => `${part} ${want ? 'not ' : ''}on show`)
      await until(hand, () => !wrong().length)
      await sleep(settle)
      call('screencapture', ['-x', '-o', `-l${shape.id}`, join(out, `front-${++count}-${name.replaceAll(/[^\w]+/g, '-')}.png`)])
      for (const what of wrong()) fail(`front, ${name}: ${what}`)
      if (read === null || !wants.chat) return
      if (typed() !== TYPED) fail(`front, ${name}: the message box has '${typed()}', not '${TYPED}'`)
      if (!lines().includes(read)) fail(`front, ${name}: the chat is not where it was read, at '${read.slice(0, 40)}'`)
    } catch (error) { fail(`front, ${name}: ${error.message}`) }
  }
  const BOTH = { workspaces: true, chat: true, arrow: false }, CHAT = { workspaces: false, chat: true, arrow: true }

  await step('1280 wide', () => size(1280, 832), BOTH)
  await step('words typed, and the chat part-way', async () => {
    ask('pasteboard', 'text', TYPED)
    click('pane-box')
    ask('key', pid, V, 'command')
    ask('scroll', pid, 'pane-thread', 600)
    await sleep(settle)
    // From the middle of what shows, as the words wrap anew in another width.
    const now = lines()
    read = now[Math.floor(now.length / 2)] ?? null
    if (read === null) throw new Error('the chat has no words on show')
  }, BOTH)
  await step('hidden by the key', key, CHAT)
  await step('back by the key', key, BOTH)
  await step('hidden by the system’s button', () => {
    const name = SYSTEM.find(on)
    if (!name) throw new Error(`nothing on show is ${SYSTEM.join(' or ')}, and the buttons at the top are ${ask('read', pid).filter(({ role, frame }) => role === 'AXButton' && frame?.[1] < 160).map(({ words }) => words.join(', ')).join('; ') || 'none'}`)
    console.log(`front: the system's button is '${name}'`)
    click(name)
  }, CHAT)
  await step('back by the chat’s arrow', () => click(PARTS.arrow), BOTH)
  // Under 760 there is one column: the chat, and Workspaces by its arrow.
  await step('700 wide', () => size(700, 760), CHAT)
  await step('Workspaces, at 700', () => click(PARTS.arrow), { workspaces: true, chat: false })
  await step('the chat again, at 700', () => click('workspace-w'), CHAT)
  await step('1280 wide again', () => size(1280, 832), BOTH)
  // Two columns made of one is where the second took the key from the first.
  await step('hidden by the key, after 700', key, CHAT)
  await step('back by the key, after 700', key, BOTH)
  await step('another workspace', () => { click(PARTS.workspaces) }, { workspaces: true, arrow: false })
  await step('the first one again', () => click('workspace-w'), BOTH)
  // Over the lists the chat stays where it is: the key is the navigation's, under it, so it is pressed twice. At 900 no chat has its own column.
  await step('900 wide', () => size(900, 760), BOTH)
  await step('the lists, at 900', () => click('to-work'), { workspaces: false, strip: true })
  await step('the chat over the lists', () => click(PARTS.strip), CHAT)
  await step('the key, over the lists', key, CHAT)
  await step('the key again, over the lists', key, CHAT)
  await step('back to the lists', () => click('to-work'), { workspaces: false, strip: true })
}
