/// The app's links: which screen each opens, and the orchestrator's.

import { getPathFromState, type LinkingOptions } from '@react-navigation/native'
import { useEffect } from 'react'
import { Linking } from 'react-native'

import { addressPaths, isOrchestrator, linkPaths } from '../links'
import { addressOf } from '../runner/source'
import { testSetup } from '../test-setup'
import type { Tabs } from './place'
import { withoutSheets } from './tab-names'

export const SCHEME = testSetup?.scheme ?? 'farcooler-spike'

const opened = testSetup?.opened ?? null

export const linking: LinkingOptions<Tabs> = {
  prefixes: [`${SCHEME}://`],
  config: { screens: linkPaths(testSetup?.screens ?? []) } as LinkingOptions<Tabs>['config'],
  getPathFromState: state => getPathFromState(withoutSheets(state as never) as never, { screens: addressPaths(testSetup?.screens ?? []) } as never),
  // A runner's link moves nothing by itself, the screen on show included (ov-2045).
  filter: url => addressOf(url) === null,
  ...(opened ? { getInitialURL: () => opened } : {}),
}
/// The same, once the owner has picked a runner or said yes to one: the app starts over on what waits on them (ov-2117).
export const connected: LinkingOptions<Tabs> = { ...linking, getInitialURL: () => `${SCHEME}://needs` }
/// The same, with no runner in use: the app opens on signing in. A link of the app's own that it was launched with still has its say.
export const signedOut: LinkingOptions<Tabs> = {
  ...linking,
  getInitialURL: async () => {
    const url = opened ?? await Linking.getInitialURL()
    return url?.startsWith(`${SCHEME}://`) && addressOf(url) === null ? url : `${SCHEME}://account`
  },
}

/// Calls `show` when a link asks for the orchestrator. The link the app was launched with counts only when `launch`:
/// after a yes to a runner the app starts over on how that runner stands.
export function useOrchestratorLink(launch: boolean, show: () => void): void {
  useEffect(() => {
    const ask = (url?: string | null): void => { if (isOrchestrator(url ?? null) || (url && testSetup?.onOrchestrator(url))) show() }
    if (launch) void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then(ask, () => {})
    const sub = Linking.addEventListener('url', ({ url }) => ask(url))
    return () => sub.remove()
  }, [launch, show])
}
