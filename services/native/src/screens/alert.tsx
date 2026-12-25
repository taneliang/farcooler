/// A question as React Native's Alert: UIKit's own alert on iOS, and what stands in for Compose's on Android.
///
/// An alert closes with either answer. So one whose try failed is shown again, with why, and one that is being tried is
/// not on the screen. React Native has no way to take one away: left open as a notification opens another tab, it stays
/// until it is answered, and is not shown twice when its page is back.

import { useEffect, useRef, type ReactNode } from 'react'
import { Alert } from 'react-native'

import type { Question } from './form'
import { useOnShow } from './on-show'

export const saidIn = ({ failed, about, text }: Pick<Question, 'failed' | 'about' | 'text'>): string => [failed, about, text].filter(Boolean).join('\n\n')

export function AskAlert(props: Question): ReactNode {
  const latest = useRef(props)
  latest.current = props
  const up = useRef(false)
  const shows = useOnShow()
  const { busy = false, failed } = props
  useEffect(() => {
    if (!shows || busy || up.current) return
    up.current = true
    const { title, dismiss, primary, destructive } = latest.current
    const answer = (what: 'onClose' | 'onSubmit') => (): void => {
      up.current = false
      latest.current[what]()
    }
    Alert.alert(title, saidIn(latest.current), [
      { text: dismiss, style: 'cancel', onPress: answer('onClose') },
      ...(primary === null ? [] : [{ text: primary, style: destructive ? 'destructive' as const : 'default' as const, onPress: answer('onSubmit') }]),
    ], { cancelable: true, onDismiss: answer('onClose') })
  }, [shows, busy, failed])
  return null
}
