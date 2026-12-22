/// The orchestrator pane's frame (ov-1751 §2, §4): docked, folded to its rail, and as a sheet over the page, in a
/// panel of Glacier's frame. What is inside is the pane's own, here a stand-in.

import '../../src/client/glacier/components/rnw/sheet'

import { layoutOf } from '@farcooler/glacier-core/select/layout'
import { Frame } from '@farcooler/screens/Frame'
import { Pane, PaneRail } from '../../src/client/glacier/shell/Pane'
import type { ShellWords } from '../../src/client/glacier/shell/words'
import type { PaneMode } from '@farcooler/glacier-core/store/store'
import { EmptyState, Skeleton } from '../../src/client/ui'
import { LONG, NONE, type Meta, type Story } from './story'

export default { title: 'Glacier/Orchestrator pane' } satisfies Meta

const WORDS = {
  pane: 'Orchestrator', orchestrator: 'Orchestrator', openPane: 'Open the orchestrator', dockPane: 'Dock the orchestrator',
  closePane: 'Close', foldPane: 'Fold the orchestrator',
} as ShellWords

function Framed({ mode, canDock = true, urgent = false, title = 'Orchestrator', loading = false }: { mode: PaneMode; canDock?: boolean; urgent?: boolean; title?: string; loading?: boolean }) {
  return <div className="story-frame">
    <Frame layout={layoutOf(1280, 800)} mode={mode} words={{ page: 'Page', pane: WORDS.pane }} data={{ pane: mode }} nav={null}
      page={<EmptyState title="The Board">Tickets are listed here.</EmptyState>}
      rail={<PaneRail words={WORDS} mac={false} open={mode === 'overlay'} onOpen={NONE}
        urgent={urgent ? { id: 'o', v: 1, terminal: 't', label: 'Orchestrator', detail: 'Asks: which runner?', glyph: 'ask', rank: 0 } : null} />}
      pane={<Pane words={{ ...WORDS, orchestrator: title }} mode={mode} mac={false} canDock={canDock} onFold={NONE} onCloseSheet={NONE} onDock={NONE}>
        {loading ? <Skeleton rows={6} /> : <EmptyState title="Nothing said yet">Ask the orchestrator for anything.</EmptyState>}
      </Pane>} />
  </div>
}

export const Docked: Story = { render: () => <Framed mode="docked" /> }
export const Collapsed: Story = { render: () => <Framed mode="collapsed" /> }
export const CollapsedUrgent: Story = { render: () => <Framed mode="collapsed" urgent /> }
export const Sheet: Story = { render: () => <Framed mode="overlay" /> }
export const SheetNoDock: Story = { render: () => <Framed mode="overlay" canDock={false} /> }
export const SheetLoading: Story = { render: () => <Framed mode="overlay" loading /> }
export const SheetLongText: Story = { render: () => <Framed mode="overlay" title={LONG} /> }
export const SheetFocus: Story = { focus: '.g-pane[data-sheet] .ui-icon-button', render: () => <Framed mode="overlay" /> }
export const Takeover: Story = { render: () => <Framed mode="takeover" /> }
