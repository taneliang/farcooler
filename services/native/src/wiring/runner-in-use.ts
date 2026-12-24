/// The runner the app reads: the one a link asks for (runner/choice.ts), or the account's.

import { useCallback, useEffect, useState } from 'react'
import { Linking } from 'react-native'

import { phoneNow } from '../account/native'
import type { Phone } from '../account/phone'
import { cancelled, confirmed, launched, left, linked, START } from '../runner/choice'
import { usePhone } from '../screens/Account'
import { testSetup } from '../test-setup'

/// The runner the app reads, and the one a link asks for (runner/choice.ts).
function useRunnerChoice() {
  const [choice, setChoice] = useState(START)
  useEffect(() => {
    const unasked = (url: string | null) => url !== null && testSetup?.unasked(url) === true
    const start = (url: string | null) => setChoice(now => launched(now, url, unasked(url)))
    void Linking.getInitialURL().then(url => start(url ?? null), () => start(null))
    const sub = Linking.addEventListener('url', ({ url }) => setChoice(now => linked(now, url, unasked(url))))
    return () => sub.remove()
  }, [])
  const connect = useCallback((asked: string) => setChoice(now => confirmed(now, asked)), [])
  const cancel = useCallback(() => setChoice(cancelled), [])
  const leave = useCallback(() => setChoice(left), [])
  return { ...choice, connect, cancel, leave }
}

/// The account's runner in use, as it is dialed.
export interface Remote { phone: Phone; id: string; ask: boolean; renews: boolean }

export function useRunnerInUse() {
  const { address, asked, connect, cancel, leave } = useRunnerChoice()
  const phone = usePhone()
  // The account's runner in use: the one it was last on, until the owner picks another. `picks` counts those, so picking the same one starts it again.
  const [picked, setPicked] = useState<{ id: string | null; picks: number; renews?: boolean }>(() => ({ id: phoneNow()?.chosen ?? null, picks: 0 }))
  // `renews`: with a new key for it (ov-2115), so its first connection takes the passkey.
  const pick = useCallback((id: string, renews = false) => {
    phoneNow()?.choose(id)
    leave()
    setPicked(now => ({ id, picks: now.picks + 1, renews }))
  }, [leave])
  const renewOther = useCallback((id: string) => pick(id, true), [pick])
  const drop = useCallback(() => setPicked(now => ({ id: null, picks: now.picks })), [])
  // The relay ended the sign-in: the runner's keys are still good, but nothing can be dialed.
  useEffect(() => { if (!phone) drop() }, [phone, drop])
  const remote: Remote | null = !address && phone && picked.id ? { phone, id: picked.id, ask: picked.picks > 0, renews: picked.renews === true } : null
  return {
    address, asked, connect, cancel, phone, pick, renewOther, drop, remote,
    /// The app starts over for another.
    key: address ?? (phone && picked.id ? `${picked.id} ${picked.picks}` : ''),
    /// The account's runner a notification needn't pick again.
    current: address ? null : picked.id,
  }
}
