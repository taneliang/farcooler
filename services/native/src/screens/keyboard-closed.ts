/// Whether a keyboard the pane made room for is gone (ov-2234). React Native takes that room back only when iOS says the
/// keyboard is leaving, and one that goes as an iPhone Duo folds, or behind another tab, may not be said: the message box
/// would stay over the tabs by its height. With nothing focused there is no keyboard to keep clear of, so that is looked
/// at as the window changes and again once it is at rest, as the pane shows or the tab changes, and after the box lets go
/// of the focus. With something focused the room is left as it is.

import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Keyboard, TextInput, useWindowDimensions } from 'react-native'

import { PaneShows, PaneTab } from '../shared/Frame'
import { useSettled } from '../wiring/settled'

/// Longer than the keyboard takes to leave: one that iOS does say is leaving takes the box down with it, as it goes.
const LEAVING = 500

/// `closed` turns the room off, and `blurred` is the message box's.
export function useKeyboardClosed(): { closed: boolean; blurred(): void } {
  const { width, height } = useWindowDimensions()
  const shows = useContext(PaneShows), tab = useContext(PaneTab)
  const { pass } = useSettled(`${width} ${height}`)
  const [closed, setClosed] = useState(false)
  const check = useCallback((): void => {
    const typing = (TextInput as unknown as { State?: { currentlyFocusedInput?(): unknown } }).State?.currentlyFocusedInput?.()
    if (!typing) setClosed(true)
  }, [])
  useEffect(() => {
    const coming = Keyboard.addListener('keyboardWillShow', () => setClosed(false))
    return () => coming.remove()
  }, [])
  useEffect(check, [check, pass, shows, tab])
  // Looked at later, so that focus moved to another box is there by then.
  const later = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(later.current), [])
  const blurred = useCallback((): void => {
    clearTimeout(later.current)
    later.current = setTimeout(check, LEAVING)
  }, [check])
  return { closed, blurred }
}
