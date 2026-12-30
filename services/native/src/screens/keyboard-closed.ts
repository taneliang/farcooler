/// Takes back the room the pane made for a keyboard that is gone (ov-2234). React Native takes it back only when iOS says
/// the keyboard is leaving, and one that goes as an iPhone Duo folds, or behind another tab, may not be said: the message
/// box would stay over the tabs by its height. With nothing focused there is no keyboard to keep clear of, so that is
/// looked at as the window changes and again once it is at rest, as the pane shows or the tab changes, and after the box
/// lets go of the focus. With something focused the room is left as it is.
///
/// The view is told what iOS didn't say, and stays enabled: React Native reads `enabled` as it hears of the next keyboard,
/// before anything has drawn again, so a view turned off here would not animate up with that one.

import { useCallback, useContext, useEffect, useRef, type RefObject } from 'react'
import { TextInput, useWindowDimensions, type KeyboardAvoidingView } from 'react-native'

import { PaneShows, PaneTab } from '../shared/Frame'
import { useSettled } from '../wiring/settled'

/// Longer than the keyboard takes to leave: one that iOS does say is leaving takes the box down with it, as it goes.
const LEAVING = 500

/// What React Native's KeyboardAvoidingView does as iOS says the keyboard is leaving. It drops the keyboard it kept, so a
/// later layout makes no room for it, and then the room. react-native-web's, which keeps no room, has no such thing.
/// duo-bars.test.mjs runs React Native's own, which holds the name.
interface Told { _onKeyboardHide?(): void }

/// `avoiding` is the KeyboardAvoidingView's ref, and `blurred` is the message box's.
export function useKeyboardClosed(): { avoiding: RefObject<KeyboardAvoidingView | null>; blurred(): void } {
  const { width, height } = useWindowDimensions()
  const shows = useContext(PaneShows), tab = useContext(PaneTab)
  const { pass } = useSettled(`${width} ${height}`)
  const avoiding = useRef<KeyboardAvoidingView>(null)
  const check = useCallback((): void => {
    const typing = (TextInput as unknown as { State?: { currentlyFocusedInput?(): unknown } }).State?.currentlyFocusedInput?.()
    if (!typing) (avoiding.current as unknown as Told | null)?._onKeyboardHide?.()
  }, [])
  useEffect(check, [check, pass, shows, tab])
  // Looked at later, so that focus moved to another box is there by then.
  const later = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(later.current), [])
  const blurred = useCallback((): void => {
    clearTimeout(later.current)
    later.current = setTimeout(check, LEAVING)
  }, [check])
  return { avoiding, blurred }
}
