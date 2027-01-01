/// What each key command does (ov-2262), by its id (glacier-core's select/keys.ts). It draws nothing, so the Node tests
/// run it with an app that only notes what it was asked.

import type { Screen } from '@farcooler/glacier-core/select/keys'
import type { Here } from '../screens/keys-here'

export interface KeyApp {
  here: Here
  /// The chat is what shows, and whether it is over the work.
  chat: boolean
  over: boolean
  /// The chat has a column of its own, or the person has hidden that; null where there is no room for it.
  beside: boolean | null
  place: Screen
  /// Two columns: what is chosen shows beside its list.
  columns: boolean
  /// What is open in the list on show, by its id.
  opened: string | null
  /// `place`'s list has something open, which in one column is over it.
  openIn(place: Screen): boolean
  sheet: boolean
  workspaces: readonly string[]
  workspace: string
  palette: { open: boolean; show(mode: 'all' | 'workspaces'): void; close(): void; step(by: 1 | -1): void; run(): void }
  /// Where the app goes (wiring/place.ts).
  work(): void
  down(): void
  toChat(): void
  /// The chat beside the work was used, or the work was. It goes nowhere.
  used(chat: boolean): void
  /// Shows the chat's own column, or hides it.
  showBeside(on: boolean): void
  back(): void
  /// Closes what is open in the list on show, and goes nowhere else.
  close(): void
  tab(place: 'needs' | 'board' | 'landings' | 'home'): void
  page(kind: 'plan' | 'account'): void
  closeSheet(): void
  /// Closes every Modal over the page: a picture, and the chat's sheets.
  closeTops(): void
  show(workspace: string): void
  /// The chat's box, once the chat is up; the Board's search field, once it is on show.
  focusChat(): void
  focusSearch(): void
}

export const CHAT_BOX = 'pane'

/// What of the app's state the key commands are listed by. Behind a sheet or a Modal the page is still drawn and its list
/// still says it is there, but the keys are not that list's.
export function keyState({ here, chat, over, open, sheet, up }: Pick<KeyApp, 'here' | 'chat' | 'over' | 'sheet'> & {
  /// A ticket or the like is open in the tab on show, over its list or beside it, and can be closed. And there is a page to go back from.
  open: boolean
  up: boolean
}): { canBack: boolean; canClose: boolean; list: boolean; box: boolean } {
  const covered = sheet || !!here.top
  return {
    canBack: covered || up,
    // The search field has an Escape of its own, while the list beside what is open is searched.
    canClose: covered || !!here.box || over || (!chat && open && !here.searching),
    list: !!here.list && !chat && !covered,
    box: !!here.box && !here.top,
  }
}

/// Closes what is over the page, so what a command goes to is seen.
export function leave(app: KeyApp): void {
  if (app.here.top) app.closeTops()
  if (app.sheet) app.closeSheet()
}

/// The commands that go somewhere.
const goes = (id: string): boolean => id === 'chat' || id === 'find' || id === 'settings' || id.startsWith('go:') || id.startsWith('workspace:')

export function act(id: string, app: KeyApp): void {
  const { here, palette } = app
  if (id === 'palette') return palette.open ? palette.close() : palette.show('all')
  if (palette.open) {
    if (id === 'up') palette.step(-1)
    else if (id === 'down') palette.step(1)
    else if (id === 'open') palette.run()
    else if (id === 'close') palette.close()
    return
  }
  if (goes(id)) leave(app)
  /// From the chat to the work under it, as it was, or to the work beside it: no touch says so there.
  const uncover = (): void => {
    if (app.chat) return (app.over ? app.down : app.work)()
    if (app.beside) app.used(false)
  }
  /// `to`'s list, on show. In one column, what is open there is over it, and Back closes that and keeps the list's scroll.
  /// The system's tab pressed again would go to its top, so it isn't pressed.
  const list = (to: 'needs' | 'board' | 'landings' | 'home'): void => {
    uncover()
    const there = app.place === to
    if (!there) app.tab(to)
    // Another list is shown as it was left, unless the list itself is what was asked for (`find`).
    if (!app.columns && (there || id === 'find') && app.openIn(to)) app.back()
  }
  switch (id) {
    case 'chat':
      // Already writing there: back to where the person was. Else to the chat's box.
      if ((app.chat || app.beside) && here.box?.testID === CHAT_BOX) { here.box.blur(); return uncover() }
      if (!app.chat) app.toChat()
      return app.focusChat()
    case 'beside': return app.beside === null ? undefined : app.showBeside(!app.beside)
    case 'back':
      if (here.top) return here.top()
      return app.sheet ? app.closeSheet() : app.back()
    case 'close':
      if (here.top) return here.top()
      if (app.sheet) return app.closeSheet()
      if (here.box) return here.box.blur()
      if (app.over) return app.down()
      return app.close()
    case 'settings': return app.page('account')
    case 'go:plan': return app.page('plan')
    case 'go:needs': case 'go:board': case 'go:landings': case 'go:home': return list(id.slice('go:'.length) as 'needs' | 'board' | 'landings' | 'home')
    case 'find':
      list('board')
      return app.focusSearch()
    case 'workspaces': return palette.show('workspaces')
    case 'workspace:next': case 'workspace:previous': {
      const { workspaces, workspace } = app, step = id.endsWith('next') ? 1 : -1
      if (workspaces.length > 1) app.show(workspaces[(workspaces.indexOf(workspace) + step + workspaces.length) % workspaces.length])
      return
    }
    case 'send': return here.box?.send()
    case 'up': return here.list?.step(-1, app.opened, app.columns)
    case 'down': return here.list?.step(1, app.opened, app.columns)
    case 'open': return here.list?.open()
  }
  if (id.startsWith('workspace:')) app.show(id.slice('workspace:'.length))
}
