'use dom'

/// Glacier's Needs you, unchanged, as an Expo DOM component (ov-1945): the
/// web screen in a WebView, over its own in-memory runner. Opening a ticket
/// is the native app's to do, so it goes out through `onTicket`.

import type { DOMProps } from 'expo/dom'
import { useEffect, useRef } from 'react'

import './glacier-css'
import { mountGlacier, Needs } from '../../../web/src/client/glacier/app'
import { NEEDS_WORDS } from '../fixture'
import { fixtureRunner } from '../runner'

export default function GlacierNeeds(props: { onTicket(key: string): Promise<void>; dom?: DOMProps }) {
  const host = useRef<HTMLDivElement>(null)
  const { onTicket } = props
  useEffect(() => {
    const mounted = mountGlacier(host.current!, fixtureRunner())
    const clock = { read: () => Date.now(), subscribe: (listener: () => void) => mounted.clock.onMinute(listener) }
    mounted.render(
      <Needs words={NEEDS_WORDS} clock={clock} canOpen={() => false}
        onTicket={need => { void onTicket(need.ticket ?? need.key) }} ticketHref={need => `#${need.ticket ?? ''}`}
        onTerminal={() => {}} onChanges={need => { void onTicket(need.ticket ?? need.key) }} />,
    )
    return () => mounted.dispose()
  }, [onTicket])
  return <div ref={host} className="g-root" style={{ flex: 1, minWidth: 0, height: '100vh', display: 'flex', flexDirection: 'column' }} />
}
