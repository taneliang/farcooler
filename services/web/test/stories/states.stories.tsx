/// Status glyph, empty state and skeleton (ov-1741): what a list shows before and without its rows.

import { Button, EmptyState, Skeleton, StatusGlyph, type Status } from '../../src/client/ui'
import { LONG, WORD, type Meta, type Story } from './story'

export default { title: 'UI/States' } satisfies Meta

const GLYPHS: [Status, number | undefined, string][] = [
  ['todo', undefined, 'Up next'], ['run', 0, 'Building, 0 of 8'], ['run', 0.62, 'Building, 5 of 8'], ['run', 1, 'Building, 8 of 8'],
  ['ask', undefined, 'Needs you'], ['done', undefined, 'Landed'], ['fail', undefined, 'Failed'],
]

export const Glyphs: Story = { render: () => <div className="story-line">{GLYPHS.map(([status, progress, label]) => <span key={label}><StatusGlyph status={status} progress={progress} label={label} /> {label}</span>)}</div> }
export const Empty: Story = { render: () => <EmptyState title="Nothing needs you" action={<Button>Ask the orchestrator</Button>}>Questions and reviews from agents land here.</EmptyState> }
export const EmptyLongText: Story = { render: () => <EmptyState title={LONG} action={<Button>{WORD}</Button>}>{LONG} {WORD}</EmptyState> }
export const Loading: Story = { render: () => <div className="story-panel"><Skeleton rows={4} label="Loading tickets" /></div> }
export const LoadingMany: Story = { render: () => <div className="story-panel"><Skeleton rows={20} /></div> }
