'use dom'

/// Glacier's Needs you, unchanged, as an Expo DOM component (ov-1945): the
/// web screen in a WebView, over its own in-memory runner. Opening a ticket
/// is the native app's to do, so it goes out through `onTicket`. Its items and
/// words are the core's (ov-1963): what the native side had the hidden core
/// make, handed in as JSON text, so both screens draw the same answers.

import type { DOMProps } from 'expo/dom'
import { useEffect, useRef } from 'react'

import './glacier-css'
import { mountGlacier, Needs } from '@farcooler/web-client/glacier/app'
import type { NeedsWords } from '@farcooler/glacier-core/select/needs'
import { fixtureRunner } from '../runner'

export default function GlacierNeeds(props: { needs: string; board: string; words: string; onTicket(key: string): Promise<void>; dom?: DOMProps }) {
  const host = useRef<HTMLDivElement>(null)
  const { onTicket, needs, board, words } = props
  useEffect(() => {
    const mounted = mountGlacier(host.current!, fixtureRunner({ needs, board }))
    const clock = { read: () => Date.now(), subscribe: (listener: () => void) => mounted.clock.onMinute(listener) }
    mounted.render(
      <Needs words={JSON.parse(words) as NeedsWords} clock={clock} canOpen={() => false}
        onTicket={need => { void onTicket(need.ticket ?? need.key) }} ticketHref={need => `#${need.ticket ?? ''}`}
        onTerminal={() => {}} onChanges={need => { void onTicket(need.ticket ?? need.key) }} />,
    )
    return () => mounted.dispose()
  }, [onTicket, needs, board, words])
  return <div ref={host} className="g-root" style={{ flex: 1, minWidth: 0, height: '100vh', display: 'flex', flexDirection: 'column' }} />
}
