'use dom'

/// The file HostilePage.tsx tries to frame (ov-2065). Framed, it tells the page
/// around it the moment its script runs, so a frame that loaded can't be taken
/// for one that didn't. On its own it says where it is, which is how the hostile
/// page learns the address. In a test build only.

import type { DOMProps } from 'expo/dom'
import { useEffect } from 'react'

if (typeof window !== 'undefined' && window.parent && window.parent !== window) window.parent.postMessage('lock: framed', '*')

export default function Framed({ here }: { here(url: string): Promise<void>; dom?: DOMProps }) {
  useEffect(() => { void here(location.href) }, [])
  return <p>A page to be framed</p>
}
