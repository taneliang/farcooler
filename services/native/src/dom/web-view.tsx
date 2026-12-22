/// The app's only web view (ov-2046; lock.ts). metro.config.js gives this file
/// to whatever imports `react-native-webview`, Expo's DOM wrapper included, and
/// this file alone gets the real one. The locks go on last, so nothing above
/// can loosen them.

import { forwardRef, useCallback, useMemo, useState, type ComponentType, type Ref } from 'react'
import { Platform, StyleSheet, View } from 'react-native'
import { WebView as RealWebView, type WebViewProps } from 'react-native-webview'

import { PageFrame } from '../../modules/fc-device/page-frame'
import { samePage, watchPage, webViewOptions } from './lock'

type Props = WebViewProps
const OpenWebView = RealWebView as unknown as ComponentType<Props & { ref?: Ref<RealWebView> }>

const nothing = (): void => {}

export const WebView = forwardRef<RealWebView, Props>(function LockedWebView({ containerStyle, onMessage, onLoadStart, ...props }, ref) {
  const own = (props.source as { uri: string }).uri
  const [life, setLife] = useState(0)
  // `life` is here so that each web view has its own.
  const page = useMemo(() => watchPage(own, Platform.OS === 'android'), [own, life])

  const start = useCallback<NonNullable<Props['onLoadStart']>>(event => {
    // Android lets a navigation through when JavaScript takes over 250 ms to
    // refuse it. Nothing loads from the network then (PageFrame), and the
    // component gets a new web view, on its own page.
    if (page.started(event.nativeEvent.url)) onLoadStart?.(event)
    else setLife(life + 1)
  }, [page, life, onLoadStart])
  const message = useCallback<NonNullable<Props['onMessage']>>(event => {
    if (page.hears(event.nativeEvent.url)) onMessage?.(event)
  }, [page, onMessage])
  const stay = useCallback<NonNullable<Props['onShouldStartLoadWithRequest']>>(({ url }) => samePage(own, url), [own])

  const Frame = Platform.OS === 'android' && !__DEV__ ? PageFrame : View
  return (
    <Frame style={[styles.frame, containerStyle]}>
      <OpenWebView key={life} ref={ref} {...props} {...webViewOptions(own)}
        onLoadStart={start} onMessage={message} onShouldStartLoadWithRequest={stay}
        // iOS cancels a new window when this is here to be told of it.
        onOpenWindow={nothing} />
    </Frame>
  )
})
export default WebView

const styles = StyleSheet.create({ frame: { flex: 1, overflow: 'hidden' } })
