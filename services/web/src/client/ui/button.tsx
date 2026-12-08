/// Button and icon button (ov-1741). Every button the system draws carries
/// `data-ui`, so the older views' global `button` rules leave it alone.

import { Button as Base } from '@base-ui/react/button'
import type { LucideIcon } from 'lucide-react'
import type { ComponentPropsWithRef } from 'react'

import { Icon, Spinner } from './states'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost'

type Props = ComponentPropsWithRef<'button'> & {
  /// Primary is the screen's one accent fill; secondary a quiet fill; ghost
  /// for heads and toolbars.
  variant?: ButtonVariant
  /// Busy: the label stays so the width does, the icon becomes the spinner,
  /// and presses do nothing while focus stays put.
  loading?: boolean
  icon?: LucideIcon
}

export function Button({ variant = 'secondary', loading = false, icon, disabled, className, children, ...rest }: Props) {
  return <Base type="button" {...rest} data-ui="button" data-variant={variant} data-loading={loading || undefined}
    aria-busy={loading || undefined} disabled={disabled || loading} focusableWhenDisabled={loading}
    className={className ? `ui-button ${className}` : 'ui-button'}>
    {loading && <Spinner />}
    {!loading && icon && <Icon of={icon} />}
    <span className="ui-button-label">{children}</span>
  </Base>
}

/// An icon alone, so `label` is its name.
export function IconButton({ icon, label, loading = false, disabled, className, ...rest }:
  Omit<ComponentPropsWithRef<'button'>, 'children'> & { icon: LucideIcon; label: string; loading?: boolean }) {
  return <Base type="button" {...rest} data-ui="icon-button" data-loading={loading || undefined}
    aria-label={label} aria-busy={loading || undefined} disabled={disabled || loading} focusableWhenDisabled={loading}
    className={className ? `ui-icon-button ${className}` : 'ui-icon-button'}>
    {loading ? <Spinner /> : <Icon of={icon} />}
  </Base>
}
