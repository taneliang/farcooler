/// A page that gives up the height the keyboard covers, so that its message box sits right on the keyboard and all of the
/// page's own content is above the box (ov-2093).
///
/// React Native's KeyboardAvoidingView measures itself in its parent and takes how far down the window that starts on
/// trust. So this is the page's outermost box, right below the header on both systems (on iOS by UnderHeader's margin,
/// header.tsx), and what the app puts over a page, such as the line that says the runner isn't connected, goes inside it.
/// One further in would be lower by that line's height, and its foot as far behind the keyboard.
///
/// On an iPhone UIKit moves a conversation and its box (follows.tsx, ov-2314), and while the page has one it gives up nothing.
/// It is told how much is covered: what the page has over the conversation shares what is left.
///
/// The window may have shrunk for the keyboard already (Android without edge to edge); then nothing is left to give up.

import { useHeaderHeight } from '@react-navigation/elements'
import { useState, type ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native'

import { Covered, Covers } from './follows'

export function AboveKeyboard({ children }: { children: ReactNode }): ReactNode {
  // Null with no conversation that UIKit moves: a terminal's tab, a review's, and Android.
  const [covers, setCovers] = useState<number | null>(null)
  return (
    <KeyboardAvoidingView testID="above-keyboard" behavior="padding" keyboardVerticalOffset={useHeaderHeight()} enabled={covers === null} style={styles.page}>
      <Covered.Provider value={setCovers}><Covers.Provider value={covers ?? 0}>{children}</Covers.Provider></Covered.Provider>
    </KeyboardAvoidingView>
  )
}

/// The same for a page that is one list or scroll view, with a field in it. iOS insets that itself, and scrolls to the field,
/// by `automaticallyAdjustKeyboardInsets`, which the page is given.
export function ScrollsAboveKeyboard({ children }: { children: ReactNode }): ReactNode {
  return Platform.OS === 'ios' ? children : <AboveKeyboard>{children}</AboveKeyboard>
}

const styles = StyleSheet.create({ page: { flex: 1 } })
