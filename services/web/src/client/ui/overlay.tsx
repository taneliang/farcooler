/// The floating parts (ov-1741): Menu, Dialog, Tooltip and Toast. Base UI
/// gives them focus, dismissal and placement; the looks are components.css.
/// Render under `CSPProvider disableStyleElements`, as the shell does.

import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { Menu as BaseMenu } from '@base-ui/react/menu'
import { Toast as BaseToast } from '@base-ui/react/toast'
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import { useState, type FormEvent, type KeyboardEvent, type ReactElement, type ReactNode } from 'react'

import { Button, IconButton } from './button'
import { Icon, Spinner, StatusGlyph, type IconName } from './states'

export type MenuEntry =
  | { separator: true; id: string }
  | { separator?: false; id: string; label: string; icon?: IconName; keys?: string; disabled?: boolean; loading?: boolean; danger?: boolean }

/// Opens on click or Enter, never on hover. Destructive entries go last,
/// after a separator.
export function Menu({ trigger, entries, onSelect, open, defaultOpen, onOpenChange }: {
  trigger: ReactElement<Record<string, unknown>>
  entries: MenuEntry[]
  onSelect: (id: string) => void
  open?: boolean
  defaultOpen?: boolean
  /// Told as it opens and closes, for entries read only when they are looked at.
  onOpenChange?: (open: boolean) => void
}) {
  return <BaseMenu.Root open={open} defaultOpen={defaultOpen} onOpenChange={onOpenChange && (next => onOpenChange(next))}>
    <BaseMenu.Trigger render={trigger} />
    <BaseMenu.Portal>
      <BaseMenu.Positioner className="ui-position" align="start" sideOffset={4}>
        {/* A tab stop of its own, so a long menu opened by a click scrolls from the keyboard too (ov-1919, axe's
            scrollable-region-focusable): its entries take focus only once the arrows reach them. */}
        <BaseMenu.Popup className="ui-menu" tabIndex={0}>
          {entries.map(entry => entry.separator
            ? <BaseMenu.Separator key={entry.id} className="ui-menu-separator" />
            : <BaseMenu.Item key={entry.id} className="ui-menu-item" label={entry.label}
              disabled={entry.disabled || entry.loading} data-loading={entry.loading || undefined}
              aria-busy={entry.loading || undefined} data-danger={entry.danger || undefined} onClick={() => onSelect(entry.id)}>
              {entry.loading ? <Spinner /> : entry.icon && <Icon of={entry.icon} />}
              <span className="ui-menu-label">{entry.label}</span>
              {entry.keys && <span className="ui-keys">{entry.keys}</span>}
            </BaseMenu.Item>)}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  </BaseMenu.Root>
}

/// One primary action at the bottom right. Ctrl or Command with Enter submits,
/// Escape and the scrim close, and focus goes back to the opener.
export function Dialog({ title, open, onClose, children, primary, onSubmit, busy = false, disabled = false, dismiss = 'Cancel', destructive = false }: {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
  primary: string
  onSubmit: () => void
  busy?: boolean
  disabled?: boolean
  /// The way out, where "Cancel" would read as the action (Cancel landing).
  dismiss?: string
  /// It ends or undoes something, so it is not the filled button a hand goes to.
  destructive?: boolean
}) {
  const submit = (event?: FormEvent) => {
    event?.preventDefault()
    if (!busy && !disabled) onSubmit()
  }
  const keys = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(event)
  }
  return <BaseDialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="ui-scrim" />
      <BaseDialog.Popup className="ui-dialog" onKeyDown={keys} aria-busy={busy || undefined}>
        <header className="ui-dialog-head">
          <BaseDialog.Title className="ui-dialog-title">{title}</BaseDialog.Title>
          <BaseDialog.Close render={<IconButton icon="x" label="Close" />} />
        </header>
        <form onSubmit={submit}>
          <div className="ui-dialog-body">{children}</div>
          <footer className="ui-dialog-foot">
            <Button variant="ghost" onClick={onClose}>{dismiss}</Button>
            <Button variant={destructive ? 'secondary' : 'primary'} type="submit" loading={busy} disabled={disabled}>{primary}</Button>
          </footer>
        </form>
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  </BaseDialog.Root>
}

/// A bottom sheet for touch: a title, a close button and a body that scrolls. Escape and the scrim close it,
/// and focus goes back to the opener (ov-1931).
export function Sheet({ title, open, onClose, closeLabel, className, children }: {
  title: string
  open: boolean
  onClose: () => void
  closeLabel: string
  className?: string
  children: ReactNode
}) {
  return <BaseDialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="ui-scrim" />
      <BaseDialog.Popup className={className} data-ui="sheet">
        <header className={className && `${className}-head`}>
          <BaseDialog.Title className={className && `${className}-title`}>{title}</BaseDialog.Title>
          <BaseDialog.Close render={<IconButton icon="x" label={closeLabel} />} />
        </header>
        {children}
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  </BaseDialog.Root>
}

/// How long the pointer rests before a tooltip shows. Keyboard focus shows it
/// at once.
export const TOOLTIP_DELAY_MS = 500

/// Where shortcuts live: the name, then the keys. `children` is the control it
/// describes, which keeps its own accessible name.
export function Tooltip({ name, keys, children, open }: {
  name: string; keys?: string; children: ReactElement<Record<string, unknown>>; open?: boolean
}) {
  return <BaseTooltip.Provider delay={TOOLTIP_DELAY_MS}>
    <BaseTooltip.Root open={open}>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner className="ui-position" sideOffset={4}>
          <BaseTooltip.Popup className="ui-tooltip" role="tooltip">
            {name}
            {keys && <span className="ui-keys">{keys}</span>}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  </BaseTooltip.Provider>
}

export type Notice = {
  title: string
  kind?: 'info' | 'error' | 'loading'
  action?: { label: string; run: () => void }
  /// A second choice, offered beside the first.
  second?: { label: string; run: () => void }
  /// Stays until dismissed, as an error does.
  sticky?: boolean
  /// The person can't dismiss it, and newer toasts wait behind it: it holds the only way to mend what it says,
  /// and goes when whoever said it takes it away.
  stays?: boolean
  /// What it is about, on its toast (`data-notice`).
  name?: string
  /// Said when the person dismisses it, not when the app takes it away.
  dismissed?(): void
}

/// A toast is only for what isn't already on screen. One at a time; an error
/// stays until dismissed and carries its fix. The app's root makes the one
/// notifier and hands it to `Toasts`; this module holds no state (ov-1754).
/// Always priority 'low': Base UI hides a 'high' toast's box, buttons and all, from screen readers (ov-1928).
export function createNotifier() {
  const manager = BaseToast.createToastManager()
  const notify = ({ title, kind = 'info', action, second, sticky, stays, dismissed, name }: Notice): string => manager.add({
    title,
    type: kind,
    timeout: kind === 'info' && !sticky ? undefined : 0,
    priority: 'low',
    actionProps: action ? { children: action.label, onClick: action.run } : undefined,
    data: { second, name, stays },
    onClose: dismissed,
  })
  return { manager, notify }
}

export type Notifier = ReturnType<typeof createNotifier>

function ToastList() {
  const { toasts: shown } = BaseToast.useToastManager()
  return shown.map(toast => <ToastBox key={toast.id} toast={toast} />)
}

/// An error's title is an alert, so it is announced at once. The rest of its box is `aria-live` off, or the
/// viewport, a polite live region, would say the title again with the buttons. A newer toast hides this one, and
/// an alert shown again is announced again, so one that has been covered is no longer an alert.
/// Base UI hides Dismiss from screen readers until the toast has the pointer or focus: `aria-hidden` false undoes
/// that, and the buttons, live region off, stay out of what any toast announces.
function ToastBox({ toast }: { toast: BaseToast.Root.ToastObject }) {
  const error = toast.type === 'error'
  const [covered, setCovered] = useState(false)
  if (toast.limited && !covered) setCovered(true)
  return <BaseToast.Root toast={toast} className="ui-toast" data-notice={toast.data?.name} aria-live={error ? 'off' : undefined}>
    <BaseToast.Content className="ui-toast-content">
      {toast.type === 'loading' && <Spinner />}
      {error && <StatusGlyph status="fail" />}
      <BaseToast.Title className="ui-toast-title">{error ? <span role={covered ? undefined : 'alert'}>{toast.title}</span> : undefined}</BaseToast.Title>
      <div className="ui-toast-actions" aria-live="off">
        {toast.actionProps && <BaseToast.Action render={<Button variant="ghost" />} />}
        {toast.data?.second && <Button variant="ghost" onClick={toast.data.second.run}>{toast.data.second.label}</Button>}
        {!toast.data?.stays && <BaseToast.Close aria-hidden={false} render={<IconButton icon="x" label="Dismiss" />} />}
      </div>
    </BaseToast.Content>
  </BaseToast.Root>
}

/// Mount once, near the root.
export function Toasts({ notifier }: { notifier: Notifier }) {
  return <BaseToast.Provider toastManager={notifier.manager} limit={1}>
    <BaseToast.Portal>
      <BaseToast.Viewport className="ui-toasts">
        <ToastList />
      </BaseToast.Viewport>
    </BaseToast.Portal>
  </BaseToast.Provider>
}
