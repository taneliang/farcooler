/// List row and sidebar item (ov-1741): the status glyph is the only state a row shows.

import { ListRow, SidebarItem } from '../../src/client/ui'
import { LONG, many, WORD, type Meta, type Story } from './story'

export default { title: 'UI/List row and sidebar item' } satisfies Meta

const rows = (props: { loading?: boolean; disabled?: boolean } = {}) => <div className="story-panel">
  <ListRow current status="ask" id="ov-1740" title="Design: a calm design system, shell and orchestrator pane" age="2m" {...props} />
  <ListRow status="run" progress={0.62} id="ov-1731" title="Native-hold reaps tmux" age="9m" {...props} />
  <ListRow status="todo" id="ov-1744" title="Gate: one compile serves the binaries and the tests" age="32m" {...props} />
  <ListRow status="done" id="ov-1732" title="Engine: a waiting landing gate gets the CPU" age="6h" {...props} />
  <ListRow status="fail" id="ov-1733" title="Relay: a dropped offer is retried" age="1d" {...props} />
</div>
const rail = (props: { loading?: boolean; disabled?: boolean } = {}, collapsed = false) => <div className={collapsed ? 'story-line' : 'story-rail'}>
  <SidebarItem icon="inbox" label="Needs you" count={2} collapsed={collapsed} {...props} />
  <SidebarItem icon="kanban" label="Board" current collapsed={collapsed} {...props} />
  <SidebarItem status="run" label="Native-hold reaps tmux servers" collapsed={collapsed} {...props} />
</div>

export const Rows: Story = { render: () => rows() }
export const RowsLoading: Story = { render: () => rows({ loading: true }) }
export const RowsDisabled: Story = { render: () => rows({ disabled: true }) }
export const RowFocus: Story = { focus: '.ui-row:nth-child(2)', render: () => rows() }
export const RowsLongText: Story = { render: () => <div className="story-panel"><ListRow status="run" id={WORD} title={LONG} age="12mo" /><ListRow status="ask" id="ov-1" title={WORD} age="now" /></div> }
export const ManyRows: Story = { render: () => <div className="story-panel">{many(40, i => <ListRow key={i} status={(['todo', 'run', 'ask', 'done', 'fail'] as const)[i % 5]} progress={0.4} id={`ov-${1700 + i}`} title={`Ticket number ${i + 1}`} age={`${i}m`} />)}</div> }
export const Sidebar: Story = { render: () => rail() }
export const SidebarCollapsed: Story = { render: () => rail({}, true) }
export const SidebarLoading: Story = { render: () => rail({ loading: true }) }
export const SidebarDisabled: Story = { render: () => rail({ disabled: true }) }
export const SidebarFocus: Story = { focus: '.ui-sidebar-item:nth-child(2)', render: () => rail() }
export const SidebarLongText: Story = { render: () => <div className="story-rail"><SidebarItem icon="inbox" label={LONG} count={1234} /><SidebarItem status="ask" label={WORD} /></div> }
