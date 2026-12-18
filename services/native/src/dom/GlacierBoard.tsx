'use dom'

/// Glacier's Board, unchanged, as an Expo DOM component (ov-1945).

import type { DOMProps } from 'expo/dom'
import { useEffect, useRef } from 'react'

import './glacier-css'
import { Board, mountGlacier } from '../../../web/src/client/glacier/app'
import { BOARD_WORDS, WORKSPACE } from '../fixture'
import { fixtureRunner } from '../runner'

const age = (ms: number): string => {
  const minutes = Math.max(0, Math.floor((Date.now() - ms) / 60_000))
  return minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
}

export default function GlacierBoard(props: { onTicket(key: string): Promise<void>; dom?: DOMProps }) {
  const host = useRef<HTMLDivElement>(null)
  const { onTicket } = props
  useEffect(() => {
    const mounted = mountGlacier(host.current!, fixtureRunner())
    const draw = (tab: string | null): void => mounted.render(
      <Board workspace={WORKSPACE} title="Board" words={BOARD_WORDS} tab={tab} onTab={draw} age={age} phone
        onOpen={id => { void onTicket(mounted.store.read().server.ticket.byId.get(id)?.key ?? id) }} />,
    )
    draw(null)
    return () => mounted.dispose()
  }, [onTicket])
  return <div ref={host} className="g-root" style={{ flex: 1, minWidth: 0, height: '100vh', display: 'flex', flexDirection: 'column' }} />
}
