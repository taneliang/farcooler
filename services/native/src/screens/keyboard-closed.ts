/// Whether a keyboard the pane made room for is gone (ov-2234). React Native takes that room back only when iOS says the
/// keyboard is leaving, and one that goes as an iPhone Duo folds, or behind another tab, may not be said: the message box
/// would stay over the tabs by its height. With nothing focused there is no keyboard to keep clear of.

import { useContext, useEffect, useState } from 'react'
import { Keyboard, TextInput, useWindowDimensions } from 'react-native'

import { PaneShows } from '../shared/Frame'

export function useKeyboardClosed(): boolean {
  const { width, height } = useWindowDimensions()
  const shows = useContext(PaneShows)
  const [closed, setClosed] = useState(false)
  useEffect(() => {
    const coming = Keyboard.addListener('keyboardWillShow', () => setClosed(false))
    return () => coming.remove()
  }, [])
  useEffect(() => {
    const typing = (TextInput as unknown as { State?: { currentlyFocusedInput?(): unknown } }).State?.currentlyFocusedInput?.()
    if (!typing) setClosed(true)
  }, [width, height, shows])
  return closed
}
