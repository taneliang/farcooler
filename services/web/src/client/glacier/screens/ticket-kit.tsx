/// A ticket's page on the web (ov-2072): services/native's screen through
/// react-native-web, with the web's kit for what a browser draws its own way:
/// VirtualList (one tab stop, J / K, `listbox`), the design system's buttons,
/// tabs, menu and dialog, the sprite's glyphs and icons, and what the
/// orchestrator's pane draws too (the message box, a question's card, a
/// reply's Markdown and files).
///
/// The props are the screen's, less the kit.

// First: where react-native-web writes its CSS, before it loads.
import '../components/rnw/sheet'

import { createContext, useCallback, useContext, useMemo, useState, type ComponentProps, type ReactNode } from 'react'

import { Ticket as Screen, TerminalDialog as SharedDialog, type ActivityListProps, type TicketDialogProps, type TicketKit, type TicketProps as ScreenProps } from '@farcooler/screens/Ticket'
import { Button, Dialog, Field, IconButton, Icon, Menu, Select, Skeleton, StatusGlyph, Tabs } from '../../ui'
import { VirtualList } from '../components/list/VirtualList'
import { Prose } from '../components/prose/Prose'
import { Composer } from './Composer'
import type { Viewing } from './Files'
import { quietLine } from '@farcooler/glacier-core/select/thread'
import { Question, QuietRows, RowBody, View, type Lines } from './Thread'

export type TicketProps = Omit<ScreenProps, 'kit'>

const none = (): void => {}

/// A picture opened over the page, with the words around it. Held beside the
/// list, so a row that scrolls away as the agent goes on doesn't take its picture with it.
type Opened = ComponentProps<typeof View>
type Open = Omit<Opened, 'onClose'>
const Viewer = createContext<(opened: Open) => void>(none)

function List(props: ActivityListProps): ReactNode {
  const { lines } = props
  const [viewing, setViewing] = useState<Open | null>(null)
  const keyOf = useCallback((i: number) => lines[i], [lines])
  return (
    <Viewer.Provider value={setViewing}>
      <VirtualList label={props.label} idPrefix="g-activity" className="g-thread g-activity" entry count={lines.length} keyOf={keyOf} row={props.row}
        estimate={32} anchor="bottom" activeKey={props.activeKey} onActive={props.onActive} onNearStart={props.onNearStart} onOpen={props.onOpen} />
      {viewing && <View {...viewing} onClose={() => setViewing(null)} />}
    </Viewer.Provider>
  )
}

function Body(props: ComponentProps<TicketKit['Body']>): ReactNode {
  const open = useContext(Viewer)
  const { words } = props
  const onView = useCallback((viewing: Viewing) => { if (words) open({ ...viewing, words: words.files }) }, [open, words])
  return <RowBody {...props} onView={onView} />
}

function Quiet({ rows, open, onToggle, terminal, words, active }: ComponentProps<TicketKit['Quiet']>): ReactNode {
  const view = useContext(Viewer)
  const onView = useCallback((viewing: Viewing) => { if (words) view({ ...viewing, words: words.files }) }, [view, words])
  return <>
    <button type="button" className="g-call-line" tabIndex={-1} aria-expanded={open} onClick={onToggle}>
      <span className="g-row-text">{quietLine(rows, words?.quiet)}</span>
      <Icon of="chevron-down" />
    </button>
    {open && <QuietRows rows={rows} terminal={terminal} words={words} active={active} onView={onView} />}
  </>
}

function Asked({ id, active, asks }: ComponentProps<TicketKit['Question']>): ReactNode {
  const shared: Lines = useMemo(() => ({ ...asks, pagePrimary: false, onOpenNeeds: none, onOpenLanding: none, onOpenAgent: none }), [asks])
  return <Question id={id} active={active} shared={shared} />
}

/// `destructive` is the app's: every primary here is drawn alike.
function Asking({ field, body, failed, destructive: _, ...props }: TicketDialogProps): ReactNode {
  return (
    <Dialog open {...props}>
      {field
        ? <Field label={field.label} value={field.value} error={failed ?? undefined} onChange={event => field.onChange(event.currentTarget.value)} autoFocus />
        : <><p>{body}</p>{failed && <p className="g-seat-why" role="alert">{failed}</p>}</>}
    </Dialog>
  )
}

const KIT: TicketKit = Object.freeze({
  List, Body, Quiet,
  Words: ({ text }: ComponentProps<TicketKit['Words']>) => <Prose text={text} stop={0} />,
  Question: Asked,
  Composer: (props: ComponentProps<TicketKit['Composer']>) => <Composer {...props} className="g-ticket-composer" />,
  Tabs: ({ items, ...props }: ComponentProps<TicketKit['Tabs']>) => <Tabs {...props} items={[...items]} />,
  Menu: ({ label, entries, onSelect }: ComponentProps<TicketKit['Menu']>) => <Menu trigger={<IconButton icon="ellipsis" label={label} />} entries={[...entries]} onSelect={onSelect} />,
  Dialog: Asking,
  Picker: ({ label, items, value, disabled, onChange }: ComponentProps<TicketKit['Picker']>) => (
    <Select hideLabel label={label} value={value} disabled={disabled} onChange={onChange} items={items.map(each => ({ id: each.id, label: each.label, disabled: each.unavailable }))} />
  ),
  Button: ({ label, name, tip, ghost, retry, large: _, primary: _filled, onPress, ...props }: ComponentProps<TicketKit['Button']>) => (
    <Button {...props} variant={ghost ? 'ghost' : 'secondary'} icon={retry ? 'rotate-ccw' : undefined} aria-label={name} title={tip} onClick={onPress}>{label}</Button>
  ),
  Back: ({ label, onPress }: ComponentProps<TicketKit['Back']>) => <IconButton icon="arrow-left" label={label} onClick={onPress} />,
  Scroll: ({ className, label, children }: ComponentProps<TicketKit['Scroll']>) => <div className={className} tabIndex={0} role="region" aria-label={label}>{children}</div>,
  Quote: ({ label, children }: ComponentProps<Required<TicketKit>['Quote']>) => <blockquote aria-label={label} tabIndex={0}>{children}</blockquote>,
  Glyph: StatusGlyph,
  Icon,
  Loading: ({ label }: { label: string }) => <Skeleton rows={6} label={label} />,
})

export function Ticket(props: TicketProps): ReactNode {
  return <Screen {...props} kit={KIT} />
}

export function TerminalDialog(props: Omit<ComponentProps<typeof SharedDialog>, 'kit'>): ReactNode {
  return <SharedDialog {...props} kit={KIT} />
}
