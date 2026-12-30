/// How much of the window the keyboard covers, in points. The system says so once it comes or goes, and not while a finger
/// drags it.

import { useEffect, useState } from 'react'
import { Keyboard, Platform } from 'react-native'

export function useKeyboard(): number {
  const [height, setHeight] = useState(() => Keyboard.metrics()?.height ?? 0)
  useEffect(() => {
    const ios = Platform.OS === 'ios'
    const subs = [
      Keyboard.addListener(ios ? 'keyboardWillShow' : 'keyboardDidShow', ({ endCoordinates }) => setHeight(endCoordinates.height)),
      Keyboard.addListener(ios ? 'keyboardWillHide' : 'keyboardDidHide', () => setHeight(0)),
    ]
    return () => { for (const sub of subs) sub.remove() }
  }, [])
  return height
}
