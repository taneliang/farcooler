/// The parts with no input states of their own (ov-1741): the icon, the
/// spinner every loading control draws, the status glyph, the empty state and
/// the skeleton. Styles are components.css; values are tokens.css.

import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

/// A Lucide icon (ISC) at the system's size and stroke, silent to a screen
/// reader: the control around it carries the words.
export function Icon({ of: Of }: { of: LucideIcon }) {
  return <Of className="ui-icon" aria-hidden focusable="false" />
}

/// What a loading control draws in place of its icon. The control says
/// `aria-busy`; this says nothing.
export function Spinner() {
  return <span className="ui-spinner" aria-hidden />
}

export type Status = 'todo' | 'run' | 'ask' | 'done' | 'fail'
export const STATUS_WORDS: Record<Status, string> = {
  todo: 'Up next', run: 'Building', ask: 'Needs you', done: 'Landed', fail: 'Failed',
}

/// The one place a row says its state, by shape first and color second: a
/// ring, a ring filling like a clock, a ring with a centre, a tick, a cross.
/// `progress` (0 to 1) is a building ring's fill. Nothing pulses.
export function StatusGlyph({ status, progress, label }: { status: Status; progress?: number; label?: string }) {
  const words = label ?? STATUS_WORDS[status]
  // An SVG, so the fill is an attribute: no inline style under the strict CSP.
  const filled = Math.round(Math.min(1, Math.max(0, progress ?? 0)) * 100)
  return <svg className="ui-status" data-status={status} viewBox="0 0 16 16" role="img" aria-label={words}>
    <title>{words}</title>
    {status === 'done' || status === 'fail'
      ? <>
        <circle className="ui-status-disc" cx="8" cy="8" r="7" />
        <path className="ui-status-mark" d={status === 'done' ? 'm5 8.2 2.1 2.1L11.2 6' : 'm5.6 5.6 4.8 4.8m0-4.8-4.8 4.8'} />
      </>
      : <>
        <circle className="ui-status-ring" cx="8" cy="8" r="6.25" />
        {status === 'ask' && <circle className="ui-status-centre" cx="8" cy="8" r="2.5" />}
        {status === 'run' && <circle className="ui-status-fill" cx="8" cy="8" r="2.25" pathLength={100}
          strokeDasharray={`${filled} 100`} transform="rotate(-90 8 8)" />}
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
