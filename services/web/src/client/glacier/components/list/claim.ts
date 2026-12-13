/// Give `list` the keyboard, as a screen does when its list first shows or
/// comes back: its keys then work with no click or Tab. It takes the focus
/// from a link, a button or nothing, and leaves it where someone is writing
/// (a field, a composer, a terminal) or in a dialog, a menu or the palette.

const HELD = ['textarea', 'input', 'select', '[contenteditable=""]', '[contenteditable="true"]', '.xterm', 'dialog', '[role="dialog"]', '[role="menu"]'].join(',')

export function claimFocus(list: HTMLElement): void {
  const holder = list.ownerDocument.activeElement?.closest(HELD)
  // A field whose page was just hidden still reads as focused until the next frame.
  if (holder && holder.getClientRects().length) return
  giveFocus(list)
}

/// Focus `list` without its ring (glacier.css): nobody moved the focus there,
/// and the list's own active row shows where its keys go. Tab or F6 into it
/// later draws the ring as ever.
export function giveFocus(list: HTMLElement): void {
  if (list.ownerDocument.activeElement === list) return
  list.dataset.given = ''
  list.addEventListener('blur', () => { delete list.dataset.given }, { once: true })
  list.focus({ preventScroll: true })
}
