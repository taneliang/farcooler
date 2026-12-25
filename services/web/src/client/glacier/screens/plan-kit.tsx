/// The Plan on the web (ov-2074): services/native's screen through
/// react-native-web, with the web's kit for what a browser draws its own way:
/// VirtualList (one tab stop, J / K, `listbox`), and the system's status
/// glyph, buttons, field and skeleton.
///
/// The props are the screen's, less the kit.

// First: where react-native-web writes its CSS, before it loads.
import '../components/rnw/sheet'

import { useCallback, useEffect, useRef, type ComponentProps, type ReactNode } from 'react'

import { Plan as Screen, type PlanKit, type PlanListProps, type PlanProps as ScreenProps } from '@farcooler/screens/Plan'
import { Button, Field, Icon, IconButton, Skeleton, StatusGlyph } from '../../ui'
import { VirtualList } from '../components/list/VirtualList'

export type { PlanWords } from '@farcooler/screens/Plan'
export type PlanProps = Omit<ScreenProps, 'kit'>

/// A row's height in px until it is measured: a title with a line under it (ov-1751).
const ROW_HEIGHT = 52

function List(props: PlanListProps): ReactNode {
  const { lines, activeKey } = props
  const keyOf = useCallback((i: number) => lines[i], [lines])
  // The keyboard's row is in view when the page opens: Back from a ticket returns to its line. The list always draws it,
  // so it is there to scroll to.
  const shown = lines.length > 0
  useEffect(() => {
    const at = activeKey === null ? -1 : lines.findIndex(line => line === activeKey)
    if (at >= 0) document.getElementById(`g-plan-${at}`)?.scrollIntoView({ block: 'nearest' })
    // Not when the rows or the choice move: that would take the page from where it is being read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown])
  return (
    <VirtualList label={props.label} idPrefix="g-plan" entry count={lines.length} keyOf={keyOf} row={props.row} estimate={ROW_HEIGHT}
      activeKey={activeKey} onActive={props.onActive} onOpen={props.onOpen} />
  )
}

const CLASSES = Object.freeze({ reorder: 'g-plan-reorder', keep: undefined, keepAll: 'g-plan-keep-all', more: undefined })

/// An initiative's Next line, being changed. What is typed is kept until the runner takes it.
function NextLine({ value, onChange, words, busy, onSubmit, onClose }: ComponentProps<PlanKit['NextLine']>): ReactNode {
  const form = useRef<HTMLFormElement>(null)
  return (
    <form ref={form} className="g-plan-next" onSubmit={event => { event.preventDefault(); onSubmit() }}
      onKeyDown={event => {
        // The list's keys are the field's letters here.
        event.stopPropagation()
        if (event.key !== 'Escape') return
        event.preventDefault()
        onClose()
      }}>
      <Field label={words.next} placeholder={words.nextHint} value={value} maxLength={500} autoFocus readOnly={busy} onChange={event => onChange(event.target.value)} />
      <span className="g-plan-acts">
        <Button type="submit" loading={busy}>{words.save}</Button>
        <Button variant="ghost" onClick={onClose}>{words.cancel}</Button>
      </span>
    </form>
  )
}

const KIT: PlanKit = Object.freeze({
  List,
  Glyph: StatusGlyph,
  Icon,
  Loading: ({ label }: { label: string }) => <Skeleton rows={8} label={label} />,
  Button: ({ label, kind, hint, busy, stop, pressed, onPress }: ComponentProps<PlanKit['Button']>) => (
    <Button variant={kind === 'keep' ? 'secondary' : 'ghost'} className={CLASSES[kind]} title={hint} tabIndex={stop} loading={busy}
      aria-pressed={pressed} onClick={onPress}>{label}</Button>
  ),
  Move: ({ up, label, hint, off, stop, onPress }: ComponentProps<PlanKit['Move']>) => (
    // Not `disabled`: the button the keyboard is on keeps the focus at the end of the order.
    <IconButton icon={up ? 'arrow-up' : 'arrow-down'} label={label} title={hint} tabIndex={stop} aria-disabled={off || undefined} onClick={off ? undefined : onPress} />
  ),
  NextLine,
})

export function Plan(props: PlanProps): ReactNode {
  return <Screen {...props} kit={KIT} />
}
