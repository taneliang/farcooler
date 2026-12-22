'use dom'

/// Glacier's Board, unchanged, as an Expo DOM component (ov-1945). Its
/// tickets and words are the core's (ov-1963), handed in as JSON text, so a
/// prop that didn't change compares equal and the page keeps its store. Turning
/// the window only draws the Board again (ov-2025), so its tab and its place stay.

import type { DOMProps } from 'expo/dom'
import { useEffect, useRef } from 'react'

import './glacier-css'
import { Board, mountGlacier } from '@farcooler/web-client/glacier/app'
import type { BoardWords } from '@farcooler/web-client/glacier/screens/Board'
import { age } from '../age'
import { WORKSPACE } from '../fixture'
import { fixtureRunner } from '../runner'

export default function GlacierBoard(props: { needs: string; board: string; words: string; narrow: boolean; onTicket(key: string): Promise<void>; dom?: DOMProps }) {
  const host = useRef<HTMLDivElement>(null)
  const { onTicket, needs, board, words, narrow } = props
  // What a draw reads: neither makes a new page when it changes, and `onTicket` is new with every draw of the app.
  const now = useRef({ narrow, onTicket })
  const redraw = useRef<(() => void) | null>(null)
  useEffect(() => {
    now.current = { narrow, onTicket }
    redraw.current?.()
  }, [narrow, onTicket])
  useEffect(() => {
    const mounted = mountGlacier(host.current!, fixtureRunner({ needs, board }))
    const said = JSON.parse(words) as BoardWords
    const ageOf = (ms: number): string => age(ms)
    const onOpen = (id: string): void => { void now.current.onTicket(mounted.store.read().server.ticket.byId.get(id)?.key ?? id) }
    let tab: string | null = null
    const onTab = (next: string): void => { tab = next; draw() }
    const draw = (): void => mounted.render(
      <Board workspace={WORKSPACE} title="Board" words={said} tab={tab} onTab={onTab} age={ageOf} narrow={now.current.narrow} onOpen={onOpen} />,
    )
    redraw.current = draw
    draw()
    return () => { redraw.current = null; mounted.dispose() }
  }, [needs, board, words])
  return <div ref={host} className="g-root" style={{ flex: 1, minWidth: 0, height: '100vh', display: 'flex', flexDirection: 'column' }} />
}
