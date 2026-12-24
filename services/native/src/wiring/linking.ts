/// The app's links: which screen each opens, and the orchestrator's.

import type { LinkingOptions } from '@react-navigation/native'
import { useEffect, useState } from 'react'
import { Linking } from 'react-native'

import { isOrchestrator, linkPaths } from '../links'
import { addressOf } from '../runner/source'
import { testSetup } from '../test-setup'
import type { Screens } from './stack'

export const SCHEME = testSetup?.scheme ?? 'farcooler-spike'

const opened = testSetup?.opened ?? null

export const linking: LinkingOptions<Screens> = {
  prefixes: [`${SCHEME}://`],
  config: { screens: linkPaths(testSetup?.screens ?? []) },
  // A runner's link moves nothing by itself, the screen on show included (ov-2045).
  filter: url => addressOf(url) === null,
  ...(opened ? { getInitialURL: () => opened } : {}),
}
/// The same, once the owner has said yes to a runner: the app starts over on how it stands.
export const connected: LinkingOptions<Screens> = { ...linking, getInitialURL: () => `${SCHEME}://runner` }

/// Whether the orchestrator is asked for full screen; the app's `orchestrator` link asks for it. The link the app was
/// launched with counts only when `launch`: after a yes to a runner the app starts over on how that runner stands.
export function useOrchestratorLink(launch: boolean): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const ask = (url?: string | null): void => { if (isOrchestrator(url ?? null)) setOpen(true) }
    if (launch) void (opened ? Promise.resolve(opened) : Linking.getInitialURL()).then(ask, () => {})
    const sub = Linking.addEventListener('url', ({ url }) => ask(url))
    return () => sub.remove()
  }, [launch])
  return [open, setOpen]
}
