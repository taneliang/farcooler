/// The rows (ov-1741): list row, sidebar item and text tabs. A current row is
/// a neutral fill that stays put when the pointer moves.

import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import type { ComponentPropsWithRef, ReactNode } from 'react'

import { Icon, Spinner, StatusGlyph, type IconName, type Status } from './states'

type RowProps = Omit<ComponentPropsWithRef<'button'>, 'title' | 'id'> & { current?: boolean; loading?: boolean }

const row = (current: boolean | undefined, loading: boolean, disabled: boolean | undefined) => ({
  type: 'button' as const,
  'aria-current': current ? ('true' as const) : undefined,
  'aria-busy': loading || undefined,
  'data-loading': loading || undefined,
  disabled: disabled || loading,
})

/// Status glyph, id, title, age. The glyph is the only thing that says the
/// state.
export function ListRow({ status, progress, id, title, age, current, loading = false, disabled, ...rest }: RowProps & {
  status: Status; progress?: number; id: string; title: string; age?: string
}) {
  return <button {...rest} {...row(current, loading, disabled)} data-ui="row" className="ui-row">
    {loading ? <Spinner /> : <StatusGlyph status={status} progress={progress} />}
    <span className="ui-row-id">{id}</span>
    <span className="ui-row-title">{title}</span>
    <span className="ui-row-age">{age}</span>
  </button>
}

/// An icon or a status glyph, a label and a faint count. Collapsed, the label
/// is the item's name and its tooltip. With `href` it is a real link, so
/// opening it in a new tab works.
export function SidebarItem({ icon, status, label, count, collapsed = false, titled = true, current, loading = false, disabled, href, className, ...rest }: RowProps & {
  id?: string; icon?: IconName; status?: Status; label: string; count?: number; collapsed?: boolean; href?: string
  /// Collapsed items name themselves with a native title. Off where a Tooltip
  /// wraps the item, so the name is not shown twice.
  titled?: boolean
}) {
  const mark: ReactNode = loading ? <Spinner /> : status ? <StatusGlyph status={status} /> : icon && <Icon of={icon} />
  const shared = {
    'data-ui': 'sidebar-item',
    className: className ? `ui-sidebar-item ${className}` : 'ui-sidebar-item',
    'aria-current': current ? ('page' as const) : undefined,
    'data-collapsed': collapsed || undefined,
    'aria-label': collapsed ? label : undefined,
    title: collapsed && titled ? label : undefined,
  }
  const words = <>
    {mark}
    {!collapsed && <span className="ui-sidebar-label">{label}</span>}
    {!collapsed && count !== undefined && <span className="ui-sidebar-count">{count}</span>}
  </>
  if (href !== undefined) return <a {...(rest as ComponentPropsWithRef<'a'>)} {...shared} href={href}>{words}</a>
  const { 'aria-current': _, ...state } = row(current, loading, disabled)
  return <button {...rest} {...state} {...shared}>{words}</button>
}

export type TabItem = { id: string; label: string; count?: number; disabled?: boolean; loading?: boolean; panel?: ReactNode }

/// Two to four views of one thing. Arrows move, Enter or Space chooses.
export function Tabs({ label, items, value, onChange }: {
  label: string; items: TabItem[]; value: string; onChange: (id: string) => void
}) {
  return <BaseTabs.Root value={value} onValueChange={next => { if (typeof next === 'string') onChange(next) }}>
    <BaseTabs.List className="ui-tabs" aria-label={label}>
      {items.map(item => <BaseTabs.Tab key={item.id} value={item.id} disabled={item.disabled} className="ui-tab" data-ui="tab"
        aria-busy={item.loading || undefined} data-loading={item.loading || undefined}>
        {item.loading && <Spinner />}
        {item.label}
        {item.count !== undefined && <span className="ui-tab-count">{item.count}</span>}
      </BaseTabs.Tab>)}
    </BaseTabs.List>
    {items.map(item => item.panel !== undefined && <BaseTabs.Panel key={item.id} value={item.id}>{item.panel}</BaseTabs.Panel>)}
  </BaseTabs.Root>
}
