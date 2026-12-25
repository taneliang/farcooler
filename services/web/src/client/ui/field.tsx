/// Input and Select (ov-1741): the label above, the hint or the error below.
/// An error names the fix.

import { Field as Base } from '@base-ui/react/field'
import { Select as BaseSelect } from '@base-ui/react/select'
import type { ComponentPropsWithRef } from 'react'

import { Icon, Spinner } from './states'

type Shared = { label: string; hint?: string; error?: string; loading?: boolean }

/// `long` is for more than a line: a box of three, which the person can make taller.
export function Field({ label, hint, error, loading = false, disabled, className, long = false, ...input }:
  Shared & { long?: boolean } & Omit<ComponentPropsWithRef<'input'>, 'value' | 'defaultValue'> & { value?: string; defaultValue?: string }) {
  return <Base.Root className={className ? `ui-field ${className}` : 'ui-field'} disabled={disabled} invalid={!!error}>
    <Base.Label className="ui-field-label">{label}</Base.Label>
    <span className="ui-field-box">
      <Base.Control {...input} render={long ? <textarea /> : undefined} className={long ? 'ui-input ui-input-long' : 'ui-input'} data-ui="input" aria-busy={loading || undefined}
        data-loading={loading || undefined} readOnly={loading || input.readOnly} />
      {loading && <Spinner />}
    </span>
    {error
      ? <Base.Error className="ui-field-error" match>{error}</Base.Error>
      : hint && <Base.Description className="ui-field-hint">{hint}</Base.Description>}
  </Base.Root>
}

export type SelectItem = { id: string; label: string; disabled?: boolean }

export function Select({ id, label, hideLabel = false, hint, error, loading = false, disabled, items, value, onChange, container }:
  Shared & {
    id?: string; hideLabel?: boolean; items: SelectItem[]; value: string | null; disabled?: boolean; onChange?: (id: string) => void
    /// Where the options are drawn: inside a modal `<dialog>` that holds the select, since everything outside one is
    /// inert while it is open. The page's body otherwise.
    container?: HTMLElement | null
  }) {
  const chosen = items.find(item => item.id === value)?.label
  return <Base.Root className="ui-field" disabled={disabled} invalid={!!error}>
    <BaseSelect.Root items={items.map(item => ({ value: item.id, label: item.label }))} value={value} disabled={disabled}
      readOnly={loading} onValueChange={next => { if (typeof next === 'string') onChange?.(next) }}>
      {!hideLabel && <BaseSelect.Label className="ui-field-label">{label}</BaseSelect.Label>}
      <BaseSelect.Trigger id={id} className="ui-select" data-ui="select" aria-label={hideLabel ? label : undefined}
        data-value={value ?? ''} title={chosen} aria-busy={loading || undefined} data-loading={loading || undefined}>
        <BaseSelect.Value className="ui-select-value" />
        {loading ? <Spinner /> : <BaseSelect.Icon className="ui-select-icon" aria-hidden><Icon of="chevron-down" /></BaseSelect.Icon>}
      </BaseSelect.Trigger>
      <BaseSelect.Portal container={container ?? undefined}>
        {/* Fixed inside a dialog (ov-1919): placed `absolute` in a scrolling `<dialog>`, WebKit counted the list into
            the dialog's overflow and scrolled the dialog sideways to show its chosen row, cutting off the dialog's
            left side. Fixed, the list is out of the dialog's flow and scroll. */}
        <BaseSelect.Positioner className="ui-position" align="start" sideOffset={4} alignItemWithTrigger={false}
          positionMethod={container ? 'fixed' : 'absolute'}>
          <BaseSelect.Popup className="ui-menu">
            <BaseSelect.List>
              {items.map(item => <BaseSelect.Item key={item.id} value={item.id} disabled={item.disabled} className="ui-menu-item">
                <BaseSelect.ItemText className="ui-menu-label">{item.label}</BaseSelect.ItemText>
                <BaseSelect.ItemIndicator><Icon of="check" /></BaseSelect.ItemIndicator>
              </BaseSelect.Item>)}
            </BaseSelect.List>
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </BaseSelect.Root>
    {error
      ? <Base.Error className="ui-field-error" match>{error}</Base.Error>
      : hint && <Base.Description className="ui-field-hint">{hint}</Base.Description>}
  </Base.Root>
}
