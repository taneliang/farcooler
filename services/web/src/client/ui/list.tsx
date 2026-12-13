/// The rows (ov-1741): list row, sidebar item and text tabs. A current row is
/// a neutral fill that stays put when the pointer moves.

import { useId, type ComponentPropsWithRef, type KeyboardEvent, type ReactNode } from 'react'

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
///
/// Made here, not from base-ui's Tabs (ov-1834): its composite list measures
/// the tab strip in a layout effect to scroll the current tab into view, and
/// that forced a layout of the whole page in the commit that first drew the
/// Board's rows, which the frame then laid out again: 3 ms of the Board's
/// first row. Two to four tabs never overflow, so nothing here reads layout.
/// The DOM and the keys are base-ui's: a tablist of buttons, one tab stop on
/// the current tab, arrows (looping) and Home / End move focus over enabled
/// tabs, and a disabled tab is focusable but not chosen.
export function Tabs({ label, items, value, onChange }: {
  label: string; items: TabItem[]; value: string; onChange: (id: string) => void
}) {
  const base = useId()
  const tabId = (id: string) => `${base}tab-${id}`
  const panelId = (id: string) => `${base}panel-${id}`
  const hasPanels = items.some(item => item.panel !== undefined)
  // The tab stop: the current tab, or the first enabled one when that is disabled.
  const stop = items.find(item => item.id === value && !item.disabled)?.id ?? items.find(item => !item.disabled)?.id
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(':scope > [role="tab"]')]
    const enabled = tabs.filter(tab => tab.getAttribute('aria-disabled') !== 'true')
    if (!enabled.length) return
    const at = enabled.indexOf(event.target as HTMLButtonElement)
    const forward = direction(event.currentTarget) === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
    const back = forward === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft'
    let to: HTMLButtonElement | undefined
    if (event.key === forward) to = enabled[(at + 1) % enabled.length]
    else if (event.key === back) to = enabled[at <= 0 ? enabled.length - 1 : at - 1]
    else if (event.key === 'Home') to = enabled[0]
    else if (event.key === 'End') to = enabled.at(-1)
    if (!to) return
    event.preventDefault()
    to.focus()
  }
  return <div data-orientation="horizontal">
    <div role="tablist" aria-label={label} aria-orientation="horizontal" data-orientation="horizontal" className="ui-tabs" onKeyDown={onKeyDown}>
      {items.map(item => {
        const selected = item.id === value
        return <button key={item.id} type="button" role="tab" id={tabId(item.id)} className="ui-tab" data-ui="tab" data-orientation="horizontal"
          aria-selected={selected} data-active={selected ? '' : undefined} aria-controls={hasPanels && selected ? panelId(item.id) : undefined}
          aria-disabled={!!item.disabled} data-disabled={item.disabled ? '' : undefined} tabIndex={item.id === stop ? 0 : -1}
          aria-busy={item.loading || undefined} data-loading={item.loading || undefined}
          onClick={() => { if (!selected && !item.disabled) onChange(item.id) }}>
          {item.loading && <Spinner />}
          {item.label}
          {item.count !== undefined && <span className="ui-tab-count">{item.count}</span>}
        </button>
      })}
    </div>
    {items.map(item => item.id === value && item.panel !== undefined &&
      <div key={item.id} role="tabpanel" id={panelId(item.id)} aria-labelledby={tabId(item.id)} tabIndex={0} data-orientation="horizontal">{item.panel}</div>)}
  </div>
}

/// The text direction an element is laid out in, read from its attribute
/// rather than its computed style (which would force a style recalculation).
function direction(node: Element): 'ltr' | 'rtl' {
  return node.closest('[dir]')?.getAttribute('dir') === 'rtl' ? 'rtl' : 'ltr'
}
