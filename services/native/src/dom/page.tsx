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
import { Component as ReactComponent, useMemo, type ComponentType, type ReactNode } from 'react'

import { classOf, offsetsOf } from '../faults/report'
import { unpack } from './lock'

export * from 'expo/dom/internal'

/// The component failed to draw: the native side is told, and draws the way on (locked-page.tsx, ov-2103).
class Drawn extends ReactComponent<{ failed?: (name: string, offsets: number[]) => unknown; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true } }
  override componentDidCatch(error: unknown): void { void this.props.failed?.(classOf(error), offsetsOf(error)) }
  override render(): ReactNode { return this.state.failed ? null : this.props.children }
}

export function registerDOMComponent(Component: ComponentType<Record<string, unknown>>): void {
  /// The component with its props as locked-page.tsx packed them; nothing until they are here.
  function Page({ packed, pageFailed, ...actions }: { packed?: string; pageFailed?: (name: string, offsets: number[]) => unknown }) {
    const data = useMemo(() => (packed === undefined ? null : unpack(packed)), [packed])
    return data && <Drawn failed={pageFailed}><Component {...data} {...actions} /></Drawn>
  }
  ;(expo as unknown as { registerDOMComponent(component: unknown): void }).registerDOMComponent(Page)
}
