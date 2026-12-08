/// The component gallery (ov-1741): every design-system component with its
/// states, on one page. A specimen marked `data-show` is drawn at rest here;
/// gallery-check.mjs forces its pseudo-class (hover, focus-visible, active)
/// through the browser, so no stylesheet carries a fake state. Disabled and
/// loading are the components' own props. Open it and hover or Tab to try any
/// of them live.

import { CSPProvider } from '@base-ui/react/csp-provider'
import {
  Bell, Inbox, Kanban, MessageSquare, Pencil, Plus, Route, Settings2, Square, SquareTerminal,
} from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'

import {
  Button, CommandPalette, Dialog, EmptyState, Field, IconButton, ListRow, Menu, notify, Select, SidebarItem, Skeleton,
  StatusGlyph, Tabs, Toasts, Tooltip, type MenuEntry, type PaletteCommand, type Status,
} from '../../src/client/ui'

const STATES = ['rest', 'hover', 'focus', 'active', 'disabled', 'loading'] as const
type State = (typeof STATES)[number]
const props = (state: State) => ({ disabled: state === 'disabled', loading: state === 'loading' })
const NONE = () => {}

/// One component's row: the same specimen in each state. `part` names the
/// element the state is on, for the check.
function States({ part, children }: { part: string; children: (state: State) => ReactNode }) {
  return <div className="g-states">
    {STATES.map(state => <figure key={state} className="g-specimen" data-state={state} data-part={part}>
      {children(state)}
      <figcaption>{state}</figcaption>
    </figure>)}
  </div>
}

function Section({ id, title, note, children }: { id: string; title: string; note: string; children: ReactNode }) {
  return <section id={id} className="g-section">
    <h2>{title}</h2>
    <p>{note}</p>
    {children}
  </section>
}

const SELECT = [{ id: 'default', label: 'Default for this runner' }, { id: 'opus', label: 'Opus' }]
const MENU: MenuEntry[] = [
  { id: 'open', label: 'Open conversation', icon: MessageSquare, keys: '↵' },
  { id: 'terminal', label: 'Show terminal', icon: SquareTerminal, keys: 'T' },
  { id: 'rename', label: 'Rename…', icon: Pencil, disabled: true },
  { id: 'sync', label: 'Refreshing', loading: true },
  { separator: true, id: 'sep' },
  { id: 'stop', label: 'Stop agent', icon: Square, danger: true },
]
const COMMANDS: PaletteCommand[] = [
  { id: 'answer', label: 'Answer the design agent on ov-1740', key: null, enabled: true, group: 'Needs you', status: 'ask' },
  { id: 'orchestrator', label: 'Ask the orchestrator…', key: 'Ctrl+J', enabled: true, group: 'Commands', icon: MessageSquare },
  { id: 'board', label: 'Go to Board', key: 'Alt+Shift+B', enabled: true, group: 'Commands', icon: Kanban },
  { id: 'close', label: 'Close Split', key: null, enabled: false, group: 'Commands', icon: Square },
]
const GLYPHS: [Status, number | undefined, string][] = [
  ['todo', undefined, 'Up next'], ['run', 0.25, 'Building, 2 of 8'], ['run', 0.62, 'Building, 5 of 8'],
  ['ask', undefined, 'Needs you'], ['done', undefined, 'Landed'], ['fail', undefined, 'Failed'],
]

function Gallery() {
  const [tab, setTab] = useState('active')
  const [dialog, setDialog] = useState(false)
  const [palette, setPalette] = useState(false)
  const [loadingPalette, setLoadingPalette] = useState(false)
  const [ran, setRan] = useState('')
  return <main className="g">
    <h1>Far Cooler components</h1>
    <p className="g-lead">The design system (ov-1741). Values are tokens.css; looks are components.css. States left to right: rest, hover, focus, active (pressed), disabled, loading.</p>

    <Section id="button" title="Button" note="One accent fill per screen. Secondary is a quiet fill; ghost lives in heads and toolbars. Busy keeps its width.">
      {(['primary', 'secondary', 'ghost'] as const).map(variant => <States key={variant} part=".ui-button">
        {state => <Button variant={variant} icon={Plus} {...props(state)}>New ticket</Button>}
      </States>)}
    </Section>

    <Section id="icon-button" title="Icon button" note="The label is its name; the tooltip carries the keys.">
      <States part=".ui-icon-button">{state => <IconButton icon={Settings2} label="Settings" {...props(state)} />}</States>
    </Section>

    <Section id="input" title="Input" note="Label above; hint or error below. An error names the fix.">
      <States part=".ui-input">{state => <Field label="Branch" defaultValue="ov-1741-tokens" {...props(state)} />}</States>
      <div className="g-line">
        <Field label="Name" placeholder="Name this workspace" error="A workspace needs a name. Type one, or press Esc to cancel." />
        <Field label="Ticket title" placeholder="What should happen" hint="One line." />
      </div>
    </Section>

    <Section id="select" title="Select" note="The same box as an input.">
      <States part=".ui-select">{state => <Select label="Model" items={SELECT} value="default" {...props(state)} />}</States>
    </Section>

    <Section id="menu" title="Menu" note="Opens on click or Enter, never on hover. Destructive entries last, after a separator.">
      <Menu trigger={<Button icon={Bell}>Agent actions</Button>} entries={MENU} onSelect={setRan} />
    </Section>

    <Section id="list-row" title="List row" note="Status glyph, id, title, age. The glyph is the only state.">
      <States part=".ui-row">{state => <ListRow status="run" progress={0.62} id="ov-1731" title="Native-hold reaps tmux" age="9m" {...props(state)} />}</States>
      <div className="g-panel">
        <ListRow current status="ask" id="ov-1740" title="Design: a calm design system, shell and orchestrator pane" age="2m" />
        <ListRow status="todo" id="ov-1744" title="Gate: one compile serves the binaries and the tests" age="32m" />
        <ListRow status="done" id="ov-1732" title="Engine: a waiting landing gate gets the CPU" age="6h" />
      </div>
    </Section>

    <Section id="tabs" title="Tabs" note="Two to four views of one thing. The current one is a quiet fill.">
      <div className="g-line">
        <Tabs label="Board" value={tab} onChange={setTab} items={[
          { id: 'active', label: 'Active', count: 4 }, { id: 'backlog', label: 'Backlog', count: 12 }, { id: 'done', label: 'Done' },
        ]} />
      </div>
      <States part=".ui-tab:last-child">
        {state => <Tabs label={`Tabs ${state}`} value="one" onChange={NONE} items={[
          { id: 'one', label: 'Active' }, { id: 'two', label: 'Backlog', ...props(state) },
        ]} />}
      </States>
    </Section>

    <Section id="dialog" title="Dialog" note="One primary at the bottom right. Ctrl or Command with Enter submits; Escape and the scrim close it.">
      <Button onClick={() => setDialog(true)} id="open-dialog">Start work…</Button>
      <Dialog title="Start work" open={dialog} onClose={() => setDialog(false)} primary="Start work"
        onSubmit={() => { setRan('start'); setDialog(false) }}>
        <Field label="Ticket" defaultValue="ov-1744" />
        <Select label="Model" items={SELECT} value="default" />
      </Dialog>
    </Section>

    <Section id="toast" title="Toast" note="Only for what isn't on screen. One at a time; errors stay and carry their fix.">
      <div className="g-line">
        <Button id="toast-error" onClick={() => notify({ title: 'Lost the runner. Reconnecting…', kind: 'error', action: { label: 'Retry now', run: () => setRan('retry') } })}>Show an error</Button>
        <Button id="toast-loading" onClick={() => notify({ title: 'Reconnecting to studio…', kind: 'loading' })}>Show a loading toast</Button>
      </div>
    </Section>

    <Section id="palette" title="Command palette" note="Takes the core's command list and teaches its keys. What needs you ranks first.">
      <div className="g-line">
        <Button id="open-palette" onClick={() => { setLoadingPalette(false); setPalette(true) }}>Open the palette</Button>
        <Button id="open-palette-loading" onClick={() => { setLoadingPalette(true); setPalette(true) }}>Open it loading</Button>
      </div>
      <CommandPalette open={palette} loading={loadingPalette} onClose={() => setPalette(false)} commands={loadingPalette ? [] : COMMANDS}
        onRun={id => { setRan(id); setPalette(false) }} />
    </Section>

    <Section id="sidebar-item" title="Sidebar item" note="Icon or status glyph, label, count. Collapsed keeps the marks.">
      <States part=".ui-sidebar-item">{state => <SidebarItem icon={Route} label="Plan" {...props(state)} />}</States>
      <div className="g-line">
        <div className="g-rail">
          <SidebarItem icon={Inbox} label="Needs you" count={2} />
          <SidebarItem icon={Kanban} label="Board" current />
          <SidebarItem status="run" label="Native-hold reaps tmux servers" />
        </div>
        <div className="g-rail g-rail-narrow">
          <SidebarItem icon={Inbox} label="Needs you" collapsed />
          <SidebarItem icon={Kanban} label="Board" current collapsed />
          <SidebarItem status="run" label="Native-hold reaps tmux servers" collapsed />
        </div>
      </div>
    </Section>

    <Section id="status" title="Status glyph" note="Shape first, color second; the word is in the tooltip. Not a control: no input states.">
      <div className="g-line">
        {GLYPHS.map(([status, progress, label]) => <span className="g-glyph" key={label}><StatusGlyph status={status} progress={progress} label={label} />{label}</span>)}
      </div>
    </Section>

    <Section id="tooltip" title="Tooltip" note="Where shortcuts live: after 500 ms of hover, or at once on keyboard focus. Not a control of its own.">
      <div className="g-line g-room">
        <Tooltip name="Hide orchestrator" keys="Ctrl+Shift+J"><Button id="tip-target">Hover or focus me</Button></Tooltip>
      </div>
    </Section>

    <Section id="empty" title="Empty state and loading" note="An empty state offers the one action that fills it. Loading keeps the layout, with no shimmer.">
      <div className="g-pair">
        <EmptyState title="Nothing needs you" action={<Button>Ask the orchestrator</Button>}>Questions and reviews from agents land here.</EmptyState>
        <div className="g-panel"><Skeleton rows={4} /></div>
      </div>
    </Section>

    <p className="g-ran" role="status">{ran && `Ran: ${ran}`}</p>
    <Toasts />
  </main>
}

createRoot(document.getElementById('gallery')!).render(<CSPProvider disableStyleElements><Gallery /></CSPProvider>)
