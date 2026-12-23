/// A web view with none of the lock (ov-2065): no policy, no refused
/// navigation, no PageFrame, and files open. It draws the control page as if it
/// were at `page`, the hostile page's own address. Only here, and only in a test
/// build, does metro.config.js give the real web view to a file that isn't
/// src/dom/web-view.tsx.

import { WebView } from 'react-native-webview'

import { CONTROL, controlPage, type Control } from './control-page'

export function Unlocked({ page, beside, framed, said }: { page: string; beside: string; framed: string; said(control: Control): void }) {
  return (
    <WebView source={{ html: controlPage(framed, beside), baseUrl: page }} style={{ height: 60 }} originWhitelist={['*']}
      allowFileAccess allowFileAccessFromFileURLs allowUniversalAccessFromFileURLs allowingReadAccessToURL={page.slice(0, page.lastIndexOf('/'))}
      onMessage={event => {
        // The framed page is a DOM component's, and may speak to the app as one.
        const { type, data } = JSON.parse(event.nativeEvent.data) as { type: string; data: Control }
        if (type === CONTROL) said(data)
      }} />
  )
}
