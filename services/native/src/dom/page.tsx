/// The page's half of the lock (ov-2046; lock.ts), first in every DOM
/// component's script: metro.config.js gives a page's entry this file as
/// `expo/dom/internal`, so the policy is set before React, the component or
/// any package either imports has run.
///
/// It is set from script because Expo's page template takes no `<meta>` of
/// ours. A policy set this way holds from then on. In development Metro serves
/// the page and its later parts over the network, so there is none.

import './page-policy'
import * as expo from 'expo/dom/internal'
import { useMemo, type ComponentType } from 'react'

import { unpack } from './lock'

export * from 'expo/dom/internal'

export function registerDOMComponent(Component: ComponentType<Record<string, unknown>>): void {
  /// The component with its props as locked-page.tsx packed them; nothing until they are here.
  function Page({ packed, ...actions }: { packed?: string }) {
    const data = useMemo(() => (packed === undefined ? null : unpack(packed)), [packed])
    return data && <Component {...data} {...actions} />
  }
  ;(expo as unknown as { registerDOMComponent(component: unknown): void }).registerDOMComponent(Page)
}
