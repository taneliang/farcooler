'use dom'

/// A ticket's review, embedded (ov-2072): the web client's own
/// (review-screen.ts), with its files, its diffs, and Approve or Request
/// changes (ov-2032). The page has no network, address or storage of its own:
/// what it asks of the runner goes through `ask` (runner/pages.ts), where it is
/// is held here, and its reading place and marks are kept by the app, which
/// outlives the page (`kept`, `keep`).

import type { DOMProps } from 'expo/dom'
import { useEffect, useRef, type CSSProperties } from 'react'

import { pageBox } from './embedded-css'
import './changes-text.css'
import { mountReview, type ReviewLinks, type ReviewRoute } from '@farcooler/web-client/review-screen'
import type { Said } from '../runner/pages'

export interface ChangesPageProps {
  workspace: string
  ticket: string
  /// The file browser, not the changes.
  files: boolean
  links: ReviewLinks
  /// The page is a phone's width: the files above the diff, not beside it.
  narrow: boolean
  /// How far in from the page's sides its content is, as the native page's is.
  edge: number
  /// How large the phone's text is, 1 as it comes (changes-text.css).
  scale: number
  link: number | null
  /// The core's sentence for a connection that went.
  closed: string
  kept: Record<string, string>
  keep(key: string, value: string): Promise<void>
  ask(call: string, body: string): Promise<Said>
  /// Approve, the window's one primary, starts or stops being drawn.
  primary(held: boolean): Promise<void>
  /// The other half: the files from the changes, and back.
  toTab(tab: 'files' | 'changes'): Promise<void>
  dom?: DOMProps
}

const halfOf = (route: ReviewRoute): 'files' | 'changes' => (route.view === 'changes' ? 'changes' : 'files')

export default function GlacierChanges(props: ChangesPageProps) {
  const { workspace, ticket, files, narrow, link } = props
  const links = JSON.stringify(props.links)
  const host = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  /// The connection, as the review tells one from the next: a new object each time.
  const runner = useRef<{ link: number; web_review(workspace: string, ticket: string, request: string): Promise<string> } | null>(null)
  const again = useRef<(() => void) | null>(null)

  useEffect(() => {
    const scroll = host.current!
    const body = document.createElement('div')
    scroll.append(body)
    const mine = files ? 'files' : 'changes'
    const ask = async (call: string, about: object): Promise<string> => {
      const said = await latest.current.ask(call, JSON.stringify(about))
      if ('said' in said) throw new Error(said.said)
      return said.out
    }
    const kept = new Map(Object.entries(latest.current.kept))
    // Where it is: the steps back are the buttons on the page (the files' own, and the parent folder).
    let route: ReviewRoute = files ? { view: 'directory', path: '' } : { view: 'changes' }
    const review = mountReview(body, scroll, {
      current: () => runner.current,
      navigate(_ticket, next) {
        if (halfOf(next) !== mine) return void latest.current.toTab(halfOf(next))
        route = next
        show()
      },
      resolve: (_ticket, next) => { route = next },
      // Every refusal comes worded but the review's own.
      failure: ({ message }) => (message === 'closed' ? latest.current.closed : message),
      onPrimary: held => void latest.current.primary(held),
      approvalResult: words => words,
      workflow: {
        // The session's half reads the runs as it approves, and takes only the approval its review offered.
        read: async () => {},
        dispatch: (_workspace, _item, { guard }) => ask('pageApprove', { guard }),
      },
      storageKey: 'review:',
      store: {
        getItem: key => kept.get(key) ?? null,
        setItem(key, value) {
          if (kept.get(key) === value) return
          kept.set(key, value)
          void latest.current.keep(key, value)
        },
      },
    })
    const show = (): void => {
      const { link: at } = latest.current
      if (at !== (runner.current?.link ?? null)) runner.current = at === null ? null : { link: at, web_review: (_workspace, _ticket, request) => ask('pageReview', { request }) }
      review.show(workspace, ticket, route, JSON.parse(links) as ReviewLinks)
    }
    again.current = show
    // The app takes the page away with its script, so the place is kept as the reading stops, not as it closes.
    let still = 0
    const onScroll = (): void => {
      clearTimeout(still)
      still = window.setTimeout(() => review.remember(), 200)
    }
    scroll.addEventListener('scroll', onScroll, { passive: true })
    show()
    return () => {
      again.current = null
      clearTimeout(still)
      scroll.removeEventListener('scroll', onScroll)
      review.close()
      body.remove()
    }
  }, [workspace, ticket, files, links])
  // Lost, what is read stays on show (ov-2111); a new connection reads it again.
  useEffect(() => { if (link !== null) again.current?.() }, [link])

  return (
    <div className="g-ticket-page" data-phone={narrow || undefined} style={pageBox(props.edge)}>
      <div className="g-changes" data-grows style={{ '--font-scale': props.scale } as CSSProperties} ref={host} />
    </div>
  )
}
