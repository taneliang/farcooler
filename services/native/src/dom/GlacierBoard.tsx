'use dom'

/// Glacier's Board, unchanged, as an Expo DOM component (ov-1945). Its
/// tickets and words are the core's (ov-1963), handed in as JSON text, so a
/// prop that didn't change compares equal and the page keeps its store.

import type { DOMProps } from 'expo/dom'
import { useEffect, useRef } from 'react'

import './glacier-css'
import { Board, mountGlacier } from '@farcooler/web-client/glacier/app'
import type { BoardWords } from '@farcooler/web-client/glacier/screens/Board'
import { age } from '../age'
import { WORKSPACE } from '../fixture'
import { fixtureRunner } from '../runner'

export default function GlacierBoard(props: { needs: string; board: string; words: string; onTicket(key: string): Promise<void>; dom?: DOMProps }) {
  const host = useRef<HTMLDivElement>(null)
  const { onTicket, needs, board, words } = props
  useEffect(() => {
    const mounted = mountGlacier(host.current!, fixtureRunner({ needs, board }))
    const draw = (tab: string | null): void => mounted.render(
      <Board workspace={WORKSPACE} title="Board" words={JSON.parse(words) as BoardWords} tab={tab} onTab={draw} age={ms => age(ms)} phone
        onOpen={id => { void onTicket(mounted.store.read().server.ticket.byId.get(id)?.key ?? id) }} />,
    )
    draw(null)
    return () => mounted.dispose()
  }, [onTicket, needs, board, words])
  return <div ref={host} className="g-root" style={{ flex: 1, minWidth: 0, height: '100vh', display: 'flex', flexDirection: 'column' }} />
}
