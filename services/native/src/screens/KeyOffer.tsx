/// The offer to renew this phone's key in its last two days (ov-2115), above
/// what a screen shows (App.tsx says which), and below its header. One at a time, the key nearest
/// its end first. Its rules are account/renewal.ts's. The passkey's sheet
/// comes only after the press. Its button isn't filled: what waits on the owner under it has the filled one.

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState, StyleSheet, View } from 'react-native'

import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import type { Phone } from '../account/phone'
import { type Offer, offers } from '../account/renewal'
import { saysNotRenewed, saysOffer } from '../account/words'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Button } from './Account'
import { BelowHeader, Clear } from './header'

/// The offer due now, looked at again when a key changes, each minute and when the app comes to the front.
function useOffer(phone: Phone | null): Offer | null {
  const { clock } = useGlacier()
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    const again = (): void => setBeat(n => n + 1)
    const stopKeys = phone?.onChange(again)
    const stopClock = clock.onMinute(again)
    const front = AppState.addEventListener('change', state => { if (state === 'active') again() })
    return () => { stopKeys?.(); stopClock(); front.remove() }
  }, [phone, clock])
  return useMemo(() => phone ? offers(phone.held, Date.now())[0] ?? null : null, [phone, beat])
}

const noStatus = (): (() => void) => () => {}

interface Renews {
  /// The runner in use, and its connection: its key is renewed under the screens.
  current: string | null
  source: RunnerSource | null
  /// Connect to another runner, renewing its key.
  onRenew: (runner: string) => void
}

/// A screen, with the offer above it while one is due. The screen stays as it is as the offer comes and goes.
export function KeyOffer({ phone, children, ...renews }: Renews & { phone: Phone | null; children: ReactNode }): ReactNode {
  const offer = useOffer(phone)
  return <>
    {offer && <BelowHeader><Offered offer={offer} {...renews} /></BelowHeader>}
    <Clear of={offer !== null}>{children}</Clear>
  </>
}

function Offered({ offer: { runner, key, left }, current, source, onRenew }: Renews & { offer: Offer }): ReactNode {
  const t = useTheme()
  const state = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status.state ?? null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const here = runner.id === current && source?.renew
  const renew = (): void => {
    if (!here) return onRenew(runner.id)
    setBusy(true)
    setSaid(null)
    here().catch(e => setSaid(saysNotRenewed((e as Error).message))).finally(() => setBusy(false))
  }
  return (
    <View testID="key-offer" style={[styles.offer, { paddingHorizontal: t.edge, backgroundColor: t.bgPanel, borderBottomColor: t.border }]}>
      <Text style={[t.type.detail, { color: t.text }]}>{saysOffer(runner.label, left, key.notices === true)}</Text>
      {said !== null && <Text testID="key-offer-said" style={[t.type.detail, { color: t.dangerText }]} accessibilityLiveRegion="polite">{said}</Text>}
      <Button id="key-renew" title={busy ? 'Renewing…' : 'Renew'} onPress={renew} disabled={busy || (!!here && state === 'dialing')} />
    </View>
  )
}

const styles = StyleSheet.create({
  offer: { paddingVertical: space['4'], gap: space['3'], borderBottomWidth: StyleSheet.hairlineWidth },
})
