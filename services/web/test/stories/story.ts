/// The stories' format (ov-1919): Component Story Format 3, the one Storybook reads, so a file here opens in
/// Storybook unchanged if we ever take it on. `default` names the component; each other export is one state of it.
/// test/browser/stories-check.mjs draws every story at 390, 768, 1024 and 1280 px, light and dark, under the app's
/// own content security policy, compares each with its picture in `shots/`, and runs axe on it.
///
/// What Storybook's `play` does in the page, a story says here as data, and the check does it from outside with a
/// real keyboard: `focus` and `click` before the picture, `keys` for the keyboard walk of a dialog, menu or select.

import type { ReactNode } from 'react'

export interface Meta {
  /// "Group/Component", as Storybook's sidebar shows it.
  title: string
  /// One of index.html's `<dialog>`s, by id, that the page holds for this file's stories: a sheet of the app's own
  /// markup, which a story fills and opens as the app does.
  sheet?: string
}

export interface Story {
  name?: string
  render(): ReactNode
  /// Tab to this element before the picture, so it shows its focus ring.
  focus?: string
  /// Click this element before the picture: a select or menu shown open.
  click?: string
  /// The picture is of the whole window, not of the story's own box: a dialog, sheet, popup or toast.
  window?: boolean
  /// The keyboard walk: Enter on `opener` opens a `role`; focus goes into it, Tab stays in a dialog, and Escape
  /// closes it with focus back on the opener. Checked at 390 and 1280 px.
  keys?: { opener: string; role: 'dialog' | 'menu' | 'listbox' }
}

/// Long words and many rows, the same in every file.
export const LONG = 'Native-hold reaps every tmux server it started when the runner restarts, including the ones a crashed agent left behind'
export const WORD = 'studio-3f9a21c0-a-very-long-runner-name-with-no-spaces-at-all'
export const many = <T,>(n: number, make: (i: number) => T): T[] => Array.from({ length: n }, (_, i) => make(i))
export const NONE = (): void => {}
