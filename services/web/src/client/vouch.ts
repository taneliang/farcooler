/// Vouching for pins: the passkey's statement of the runners a device can dial
/// (pins.ts, ov-1597). Kept beside app.ts so that file stays inside the line
/// budget.

import type { Device, Passkey, Signed } from './device'
import type { Asking, Vouch } from './join-session'
import { type PinCall, type Prepared, preparePins, savePins } from './pins'

/// The passkey signs a statement of the runners `draft` can dial with their
/// host keys, so a browser with the same passkey and no PRF can take those
/// pins from the relay without trusting it for them (pins.ts, ov-1597).
///
/// The statement is made now, while the code is on screen. The function this
/// answers asks for the touch before it awaits anything, as Safari wants it
/// from a click, and resolves once the touch is over. The relay keeps the
/// statement behind it. Nothing here stops the runners being kept: a touch
/// refused, or a statement the relay didn't keep, leaves the next
/// enrollment's statement to cover them.
///
/// With `asking`, a session-key request being made (join-session.ts), the
/// statement asks for that key too, and the person is verified where they can
/// be, which the runner requires. What was signed is answered, or null.
export function vouch(session: { device: Device }, draft: Device, rp: string, sign: (passkey: Passkey, challenge: Uint8Array, verify: boolean) => Promise<Signed>, call: PinCall, asking?: Promise<Asking | null>): () => Promise<Vouch | null> {
  let ready: Prepared | null | undefined
  const preparing = Promise.resolve(asking).then(asked => preparePins(draft, rp, Date.now(), asked?.request)).then(
    prepared => (ready = prepared),
    () => (ready = null),
  )
  return async () => {
    if (ready === undefined) await preparing
    const prepared = ready
    const passkey = session.device.passkey
    if (!prepared || !passkey) return null
    let answer: Signed
    try {
      answer = await sign(passkey, prepared.challenge, !!prepared.statement.session)
    } catch (e) {
      // The next enrollment's statement covers these runners too.
      console.info('pin-statement', (e as Error).message)
      return null
    }
    void savePins(call, session.device, rp, prepared, answer).then(
      saved => saved !== 'saved' && console.error('pin-statement', saved),
      e => console.error('pin-statement', e),
    )
    return { prepared, signed: answer }
  }
}
