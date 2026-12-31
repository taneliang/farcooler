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
import { saysNotRenewed, saysOffer, saysRenew, saysWordless } from '../account/words'
import { onStanding, standing } from '../notices/native'
import type { RunnerSource } from '../runner/source'
import { Text } from '../shared/text'
import { space, useTheme } from '../shared/theme'
import { Button } from './Button'
import { BelowHeader, Clear } from './header'
import { Act, Apart, Foot } from './rows'

/// A number that changes when this phone's keys may read differently: as one changes, each minute and when the app comes to the front.
function useKeyBeat(phone: Phone | null): number {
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

/// The offer due now. `older`: also for a key that is only older than notifications.
export function useOffer(phone: Phone | null, older: boolean): Offer | null {
  const beat = useKeyBeat(phone)
  const on = useSyncExternalStore(onStanding, standing) === 'on'
  return useMemo(() => phone && offerOf(phone, Date.now(), on, older), [phone, beat, on, older])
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
/// `older`: whether to offer a key only because it is older than notifications, which Account says in its own place.
export function KeyOffer({ phone, older, children, ...renews }: Renews & { phone: Phone | null; older: boolean; children: ReactNode }): ReactNode {
  const offer = useOffer(phone, older)
  // Keyed by its runner: a try at one runner's key, and why it failed, are never said under another's.
  return <>
    {offer && <BelowHeader><Offered key={offer.runner.id} offer={offer} {...renews} /></BelowHeader>}
    <Clear of={offer !== null}>{children}</Clear>
  </>
}

function Offered({ offer: { runner, key, left, ends, lacks }, ...renews }: Renews & { offer: Offer }): ReactNode {
  const t = useTheme()
  const { said, button } = useRenew({ id: 'key-renew', runner: runner.id, ...renews })
  const words = lacks ? saysWordless(runner.label, lacks, ends ? left : null) : saysOffer(runner.label, left, key.notices === true)
  return (
    <View testID="key-offer" style={[styles.offer, { paddingHorizontal: t.edge, backgroundColor: t.bgPanel, borderBottomColor: t.border }]}>
      <Text style={[t.type.detail, { color: t.text }]}>{words}</Text>
      {said !== null && <Text testID="key-renew-said" style={[t.type.detail, { color: t.dangerText }]} accessibilityLiveRegion="polite">{said}</Text>}
      <Button {...button} />
    </View>
  )
}

type Renewal = Renews & { id: string; runner: string; /** This phone has no current key for it, so there is none to renew. */ makes?: boolean }

/// The button that renews `runner`'s key, and why the last try didn't.
function useRenew({ id, runner, makes = false, current, source, onRenew }: Renewal) {
  const state = useSyncExternalStore(source?.onStatus ?? noStatus, () => source?.status.state ?? null)
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<string | null>(null)
  const here = runner === current && source?.renew
  const renew = (): void => {
    if (!here) return onRenew(runner)
    setBusy(true)
    setSaid(null)
    here().catch(e => setSaid(saysNotRenewed((e as Error).message, makes))).finally(() => setBusy(false))
  }
  return { said, button: { id, title: saysRenew(makes, busy), onPress: renew, disabled: busy || (!!here && state === 'dialing') } }
}

/// The same on Account: the button as a row, and why `runner`'s key wants renewing under it.
export function Renew({ words, ...renewal }: Renewal & { words: string }): ReactNode {
  const { said, button } = useRenew(renewal)
  return (
    <>
      <Apart />
      <Act {...button} first last />
      <Foot>{words}</Foot>
      {said !== null && <Foot id={`${renewal.id}-said`} bad>{said}</Foot>}
    </>
  )
}

const styles = StyleSheet.create({
  // Over the conversation's list, which reaches up past it (NativeOrchestrator.tsx), as `BelowHeader` is on iOS.
  offer: { zIndex: 1, paddingVertical: space['4'], gap: space['3'], borderBottomWidth: StyleSheet.hairlineWidth },
})
