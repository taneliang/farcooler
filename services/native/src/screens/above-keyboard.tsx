/// A page that gives up the height the keyboard covers, so that its message box sits right on the keyboard and all of the
/// page's own content is above the box (ov-2093).
///
/// React Native's KeyboardAvoidingView measures itself in its parent and takes how far down the window that starts on
/// trust. So this is the page's outermost box, right below the header on both systems (on iOS by UnderHeader's margin,
/// header.tsx), and what the app puts over a page, such as the line that says the runner isn't connected, goes inside it.
/// One further in would be lower by that line's height, and its foot as far behind the keyboard.
///
/// The window may have shrunk for the keyboard already (Android without edge to edge); then nothing is left to give up.

import { useHeaderHeight } from '@react-navigation/elements'
import type { ReactNode } from 'react'
import { KeyboardAvoidingView, Platform, StyleSheet } from 'react-native'

export function AboveKeyboard({ children }: { children: ReactNode }): ReactNode {
  return <KeyboardAvoidingView testID="above-keyboard" behavior="padding" keyboardVerticalOffset={useHeaderHeight()} style={styles.page}>{children}</KeyboardAvoidingView>
}

/// The same for a page that is one list or scroll view, with a field in it. iOS insets that itself, and scrolls to the field,
/// by `automaticallyAdjustKeyboardInsets`, which the page is given.
export function ScrollsAboveKeyboard({ children }: { children: ReactNode }): ReactNode {
  return Platform.OS === 'ios' ? children : <AboveKeyboard>{children}</AboveKeyboard>
}

const styles = StyleSheet.create({ page: { flex: 1 } })
