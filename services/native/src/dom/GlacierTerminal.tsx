'use dom'

/// The terminal on a ticket's page, embedded (ov-2072): the web client's own
/// (ticket-terminal.ts: xterm and the runner's writer lease), in a page with no
/// network and no wasm. What it asks of the runner goes through `ask`
/// (runner/pages.ts), a stream's bytes come back through the handle's `heard`,
/// and the core's decisions on each key are a table (core/terminal-rules.ts).

import { useDOMImperativeHandle, type DOMImperativeFactory, type DOMProps } from 'expo/dom'
import { useCallback, useEffect, useMemo, useRef, type Ref } from 'react'

import { pageBox } from './embedded-css'
import './terminal.css'
import { TerminalScreen } from '@farcooler/web-client/terminal-screen'
import { mountTicketTerminal, type TerminalTold, type TicketTerminal } from '@farcooler/web-client/ticket-terminal'
import type { WebPane, WebRunner } from 'fc-web'
import { rulesOf, type RuleTable } from '../core/terminal-rules'
import type { Heard, Said } from '../runner/pages'
import { fromBase64, toBase64 } from '../runner/wire'

export interface TerminalHandle extends DOMImperativeFactory {
  heard(...args: unknown[]): void
}

export interface TerminalPageProps {
  ref?: Ref<TerminalHandle>
  terminal: string
  /// The bar's words, `{columns}` and `{rows}` in them, and what it adds while what is typed goes to the agent.
  bar: string
  typing: string
  /// How far in from the page's sides its content is, as the native page's is.
  edge: number
  rules: RuleTable
  /// The connection it is on; null while there is none, or while the page is out of sight. A new one attaches again.
  link: string | null
  ask(call: string, body: string): Promise<Said>
  dom?: DOMProps
}

type Runner = Pick<WebRunner, 'terminals' | 'attach' | 'terminal_writer_supported' | 'terminal_writer' | 'on_terminal_writer_change'>

/// One connection, as the terminal asks for it.
function runnerOver(ask: (call: string, body: object) => Promise<string>, streams: Map<string, (data: string | null) => void>, next: () => string) {
  let moved: ((terminal: string | null) => void) | undefined
  const runner: Runner = {
    terminals: () => ask('pageTerminals', {}),
    async attach(_terminal, output, ended) {
      const stream = next()
      // Before the call, so nothing the runner says first is missed.
      streams.set(stream, data => (data === null ? ended() : output(fromBase64(data))))
      try {
        await ask('pageAttach', { stream })
      } catch (error) {
        streams.delete(stream)
        throw error
      }
      return {
        async write(bytes: Uint8Array) { await ask('pageWrite', { stream, data: toBase64(bytes) }) },
        async resize(columns: number, rows: number) { await ask('pageResize', { stream, columns, rows }) },
        async close() {
          streams.delete(stream)
          await ask('pageDetach', { stream }).catch(() => {})
        },
        free() {},
      } as unknown as WebPane
    },
    // A runner with no lease answers `null`, which the terminal takes as leave to type.
    terminal_writer_supported: () => true,
    terminal_writer: (_terminal, action) => ask('pageWriter', { action }),
    on_terminal_writer_change: listener => { moved = listener },
  }
  return { runner: runner as WebRunner, moved: (terminal: string | null) => moved?.(terminal) }
}

export default function GlacierTerminal(props: TerminalPageProps) {
  const { terminal, link } = props
  const latest = useRef(props)
  latest.current = props
  const streams = useRef(new Map<string, (data: string | null) => void>()).current
  const count = useRef(0)
  const over = useMemo(() => link === null ? null : runnerOver(async (call, body) => {
    const said = await latest.current.ask(call, JSON.stringify(body))
    if ('said' in said) throw new Error(said.said)
    return said.out
  }, streams, () => String(++count.current)), [link, streams])
  const now = useRef(over)
  const view = useRef<TicketTerminal | null>(null)

  useDOMImperativeHandle(props.ref as Ref<TerminalHandle>, () => ({
    heard(...args: unknown[]) {
      const heard = args[0] as Heard
      if (heard.kind === 'writer') now.current?.moved(heard.terminal)
      else streams.get(heard.stream)?.(heard.data)
    },
  }), [streams])

  const mount = useCallback((host: HTMLElement, told: TerminalTold) => {
    const { rules } = latest.current
    const mounted = mountTicketTerminal(host, terminal, {
      current: () => now.current?.runner ?? null,
      // The runner's refusals come worded; the terminal's own go by their names.
      failure: ({ message }) => rules.said[message] ?? message,
      rules: rulesOf(rules),
    }, told)
    view.current = mounted
    return () => { view.current = null; mounted.dispose() }
  }, [terminal])

  useEffect(() => {
    if (now.current === over) return
    now.current = over
    if (over) view.current?.resume()
    else view.current?.disconnect()
  }, [over])

  return (
    <div className="g-ticket-page" style={pageBox(props.edge)}>
      <TerminalScreen bar={({ columns, rows }) => props.bar.replace('{columns}', String(columns)).replace('{rows}', String(rows))} typing={props.typing} mount={mount} />
    </div>
  )
}
