/// A question with two answers. On iOS and Android it is the system's alert (ask.ios.tsx, ask.android.tsx); the web
/// export has none, so there it is a sheet.

import type { ReactNode } from 'react'

import { Form, type Question } from './form'
import { Sheet } from './sheet'

export function Ask(props: Question): ReactNode {
  return <Sheet open onClose={props.onClose}><Form {...props} /></Sheet>
}
