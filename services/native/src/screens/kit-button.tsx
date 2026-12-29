/// The page's button (shared/Action.tsx) with the system's spinner over its words while what it does is under way: what
/// the kits, a question's card and a sheet's answers are pressed by in the app.

import type { ReactNode } from 'react'

import { Action, type ActionProps } from '../shared/Action'
import { useTheme } from '../shared/theme'
import { Spinner } from './spinner'

export function KitButton({ busy, ...props }: Omit<ActionProps, 'busy'> & { busy?: boolean }): ReactNode {
  const t = useTheme()
  return <Action {...props} busy={busy && <Spinner small color={props.variant === 'primary' ? t.primary.words : props.destructive ? t.dangerText : t.text} />} />
}
