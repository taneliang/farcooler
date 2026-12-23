/// Landings on the web (ov-2073): services/native's screen through
/// react-native-web, with the web's kit for what a browser draws its own way:
/// VirtualList (one tab stop, J / K, `listbox`), and the system's status
/// glyph, buttons, menu, dialog and skeleton.
///
/// The props are the screen's, less the kit.

// First: where react-native-web writes its CSS, before it loads.
import '../components/rnw/sheet'

import { useCallback, useEffect, type ComponentProps, type ReactNode } from 'react'

import { Landings as Screen, RepairQuestion as Question, type LandingsKit, type LandingsListProps, type LandingsProps as ScreenProps } from '@farcooler/screens/Landings'
import { Button, Dialog, IconButton, Menu, Skeleton, StatusGlyph } from '../../ui'
import { VirtualList } from '../components/list/VirtualList'

export type { LandingsWords } from '@farcooler/screens/Landings'
export type LandingsProps = Omit<ScreenProps, 'kit'>

function List(props: LandingsListProps): ReactNode {
  const { lines, activeKey } = props
  const keyOf = useCallback((i: number) => lines[i], [lines])
  // The keyboard's row is in view when the page opens and when it was chosen elsewhere (the thread's line for a
  // landing). The list always draws it, so it is there to scroll to.
  const shown = lines.length > 0
  useEffect(() => {
    const at = activeKey === null ? -1 : lines.findIndex(line => line === activeKey)
    if (at >= 0) document.getElementById(`g-landings-${at}`)?.scrollIntoView({ block: 'nearest' })
    // Not when the rows move: that would take the page from where it is being read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, shown])
  return (
    <VirtualList label={props.label} idPrefix="g-landings" entry count={lines.length} keyOf={keyOf} row={props.row} estimate={props.rowHeight}
      activeKey={activeKey} onActive={props.onActive} onOpen={props.onOpen} onNearEnd={props.onNearEnd} nextPage={props.nextPage} />
  )
}

const KIT: LandingsKit = Object.freeze({
  List,
  Glyph: StatusGlyph,
  Loading: ({ label }: { label: string }) => <Skeleton rows={8} label={label} />,
  Button: ({ label, retry, hint, busy, stop, onPress }: ComponentProps<LandingsKit['Button']>) => (
    <Button variant={retry ? 'ghost' : 'secondary'} icon={retry ? 'rotate-ccw' : undefined} className={retry ? 'g-landing-retry' : undefined}
      title={hint} tabIndex={stop} loading={busy} onClick={onPress}>{label}</Button>
  ),
  Menu: ({ label, stop, ...props }: ComponentProps<LandingsKit['Menu']>) => (
    <Menu {...props} trigger={<IconButton icon="ellipsis" label={label} className="g-landing-menu" tabIndex={stop} />} />
  ),
  Question: ({ title, landing, text, field, value, onChange, keep, ...props }: ComponentProps<LandingsKit['Question']>) => (
    <Dialog {...props} title={title} open primary={title} dismiss={keep}>
      <p className="g-repair-what"><span className="g-key">{landing.key}</span> {landing.title}</p>
      <p>{text}</p>
      {field !== null && (
        <label className="g-repair-reason">{field}
          <textarea value={value} onChange={event => onChange(event.target.value)} />
        </label>
      )}
    </Dialog>
  ),
})

export function Landings(props: LandingsProps): ReactNode {
  return <Screen {...props} kit={KIT} />
}

export function RepairQuestion(props: Omit<ComponentProps<typeof Question>, 'kit'>): ReactNode {
  return <Question {...props} kit={KIT} />
}
