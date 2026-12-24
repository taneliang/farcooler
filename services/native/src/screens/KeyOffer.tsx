/// The offer to renew this phone's key in its last two days (ov-2115), or at
/// once when no notification can say what it is about with it (ov-2160), above
/// what a screen shows (App.tsx says which), and below its header. One at a time, the key nearest
/// its end first. Its rules are account/renewal.ts's. The passkey's sheet
/// comes only after the press. Its button isn't filled: what waits on the owner under it has the filled one.

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { AppState, StyleSheet, View } from 'react-native'

import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import type { Phone } from '../account/phone'
import { type Offer, offerOf } from '../account/renewal'
import { saysNotRenewed, saysOffer, saysWordless } from '../account/words'
import { onStanding, standing } from '../notices/native'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Button } from './Button'
import { BelowHeader, Clear } from './header'

/// A number that changes when this phone's keys may read differently: as one changes, each minute and when the app comes to the front.
export function useKeyBeat(phone: Phone | null): number {
  const { clock } = useGlacier()
  const [beat, setBeat] = useState(0)
  useEffect(() => {
    const again = (): void => setBeat(n => n + 1)
    const stopKeys = phone?.onChange(again)
    const stopClock = clock.onMinute(again)
    const front = AppState.addEventListener('change', state => { if (state === 'active') again() })
    return () => { stopKeys?.(); stopClock(); front.remove() }
  }, [phone, clock])
  return beat
}

/// The offer due now.
function useOffer(phone: Phone | null, notices: boolean): Offer | null {
  const beat = useKeyBeat(phone)
  const on = useSyncExternalStore(onStanding, standing) === 'on' && notices
  return useMemo(() => phone && offerOf(phone, Date.now(), on), [phone, beat, on])
}

const noStatus = (): (() => void) => () => {}

export interface Renews {
  /// The runner in use, and its connection: its key is renewed under the screens.
  current: string | null
  source: RunnerSource | null
  /// Connect to another runner, renewing its key.
  onRenew: (runner: string) => void
}

/// A screen, with the offer above it while one is due. The screen stays as it is as the offer comes and goes.
/// `notices`: whether to offer a key only for its notifications, which Account says in its own place.
export function KeyOffer({ phone, notices, children, ...renews }: Renews & { phone: Phone | null; notices: boolean; children: ReactNode }): ReactNode {
  const offer = useOffer(phone, notices)
  return <>
    {offer && <BelowHeader><Offered offer={offer} {...renews} /></BelowHeader>}
    <Clear of={offer !== null}>{children}</Clear>
  </>
}

function Offered({ offer: { runner, key, left, why }, ...renews }: Renews & { offer: Offer }): ReactNode {
  const t = useTheme()
  return (
    <View testID="key-offer" style={[styles.offer, { paddingHorizontal: t.edge, backgroundColor: t.bgPanel, borderBottomColor: t.border }]}>
      <Renew key={runner.id} id="key-renew" runner={runner.id} words={why === 'ends' ? saysOffer(runner.label, left, key.notices === true) : saysWordless(runner.label, 'old')} {...renews} />
    </View>
  )
}

/// Why `runner`'s key wants renewing, and the button that does it.
export function Renew({ id, runner, words, current, source, onRenew }: Renews & { id: string; runner: string; words: string }): ReactNode {
  const t = useTheme()
  const state = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status.state ?? null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const here = runner === current && source?.renew
  const renew = (): void => {
    if (!here) return onRenew(runner)
    setBusy(true)
    setSaid(null)
    here().catch(e => setSaid(saysNotRenewed((e as Error).message))).finally(() => setBusy(false))
  }
  return (
    <View style={styles.renew}>
      <Text style={[t.type.detail, { color: t.text }]}>{words}</Text>
      {said !== null && <Text testID={`${id}-said`} style={[t.type.detail, { color: t.dangerText }]} accessibilityLiveRegion="polite">{said}</Text>}
      <Button id={id} title={busy ? 'Renewing…' : 'Renew'} onPress={renew} disabled={busy || (!!here && state === 'dialing')} />
    </View>
  )
}

const styles = StyleSheet.create({
  offer: { paddingVertical: space['4'], borderBottomWidth: StyleSheet.hairlineWidth },
  renew: { gap: space['3'] },
})
