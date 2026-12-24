/// The parts with no input states of their own (ov-1741): the icon, the
/// spinner every loading control draws, the status glyph, the empty state and
/// the skeleton. Styles are components.css; values are tokens.css.

import type { ReactNode } from 'react'

import type { IconName } from '@farcooler/screens/icons'

export type { IconName }

/// An icon from the list the app has too, drawn from the one sprite as Lucide's
/// (ISC). Its size and stroke follow the text it is in (components.css). It is
/// silent to a screen reader: the control around it carries the words.
export function Icon({ of }: { of: IconName }) {
  // The size attributes hold it at an icon's size where no stylesheet has.
  return <svg className="ui-icon" width="16" height="16" aria-hidden focusable="false"><use href={`#i-${of}`} /></svg>
}

/// What a loading control draws in place of its icon. The control says
/// `aria-busy`; this says nothing.
export function Spinner() {
  return <span className="ui-spinner" aria-hidden />
}

/// The connection is coming back by itself (ov-1909): a small spinner that
/// names it to a screen reader and a pointer, and nothing while there are no words.
export function Linking({ words }: { words?: string }) {
  if (!words) return null
  return <span className="ui-linking" role="status" title={words}><Spinner /><span className="sr-only">{words}</span></span>
}

export type Status = 'todo' | 'run' | 'ask' | 'done' | 'fail'
export const STATUS_WORDS: Readonly<Record<Status, string>> = Object.freeze({
  todo: 'Up next', run: 'Building', ask: 'Needs you', done: 'Landed', fail: 'Failed',
})

/// The one place a row says its state, by shape first and color second: a
/// ring, a ring filling like a clock, a ring with a centre, a tick, a cross.
/// `progress` (0 to 1) is a building ring's fill. Nothing pulses.
/// `tip={false}` when what holds the glyph shows the same words on hover:
/// the glyph then names itself to assistive tech alone, with no `<title>`.
export function StatusGlyph({ status, progress, label, tip = true }: { status: Status; progress?: number; label?: string; tip?: boolean }) {
  const words = label ?? STATUS_WORDS[status]
  // The shapes are the sprite's; the fill is an attribute, so there is no
  // inline style under the strict CSP.
  const filled = Math.round(Math.min(1, Math.max(0, progress ?? 0)) * 100)
  const shape = (name: string, part: string) => <use href={`#s-${name}`} className={`ui-status-${part}`} />
  return <svg className="ui-status" data-status={status} viewBox="0 0 16 16" role="img" aria-label={words}>
    {tip && <title>{words}</title>}
    {status === 'done' || status === 'fail'
      ? <>{shape('disc', 'disc')}{shape(status, 'mark')}</>
      : <>
        {shape('ring', 'ring')}
        {status === 'ask' && shape('centre', 'centre')}
        {status === 'run' && <use href="#s-fill" className="ui-status-fill" strokeDasharray={`${filled} 100`} />}
      </>}
  </svg>
}

/// What will appear here, and the one action that fills it.
export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="ui-empty">
    <p className="ui-empty-title">{title}</p>
    {children && <p className="ui-empty-body">{children}</p>}
    {action}
  </div>
}

/// Rows at a list row's real height while it loads. Static: no shimmer.
export function Skeleton({ rows = 3, label = 'Loading' }: { rows?: number; label?: string }) {
  return <div className="ui-skeleton" role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: rows }, (_, i) => <div className="ui-skeleton-row" key={i} aria-hidden>
      <i className="ui-skeleton-glyph" /><i className="ui-skeleton-id" /><i className="ui-skeleton-title" />
    </div>)}
  </div>
}
