/// The app's links: which screen each opens, and the orchestrator's.

import { getPathFromState, getStateFromPath, type LinkingOptions } from '@react-navigation/native'
import { useEffect } from 'react'
import { Linking } from 'react-native'

import { addressPaths, isOrchestrator, linkPaths } from '../links'
import { addressOf } from '../runner/source'
import { testSetup } from '../test-setup'
import type { Tabs } from './place'
import { withoutSheets } from './tab-names'

export const SCHEME = testSetup?.scheme ?? 'farcooler-spike'

const opened = testSetup?.opened ?? null

/// Whether a link has named a page since the app opened.
let named = false
export const linkNamed = (): boolean => named

export const linking: LinkingOptions<Tabs> = {
  prefixes: [`${SCHEME}://`],
  config: { screens: linkPaths(testSetup?.screens ?? []) } as LinkingOptions<Tabs>['config'],
  getStateFromPath: (path, options) => {
    const state = getStateFromPath(path, options)
    if (state) named = true
    return state
  },
  getPathFromState: state => getPathFromState(withoutSheets(state as never) as never, { screens: addressPaths(testSetup?.screens ?? []) } as never),
  // A runner's link moves nothing by itself, the screen on show included (ov-2045).
  filter: url => addressOf(url) === null,
  ...(opened ? { getInitialURL: () => opened } : {}),
}
/// The same, once the owner has said yes to a runner: the app starts over on how it stands.
export const connected: LinkingOptions<Tabs> = { ...linking, getInitialURL: () => `${SCHEME}://runner` }

/// Calls `show` when a link asks for the orchestrator. The link the app was launched with counts only when `launch`:
/// after a yes to a runner the app starts over on how that runner stands.
export function useOrchestratorLink(launch: boolean, show: () => void): void {
  useEffect(() => {
    const ask = (url?: string | null): void => { if (isOrchestrator(url ?? null)) show() }
    if (launch) void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then(ask, () => {})
    const sub = Linking.addEventListener('url', ({ url }) => ask(url))
    return () => sub.remove()
  }, [launch, show])
}
