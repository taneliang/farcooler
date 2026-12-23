// Saving a browser's runners for the phone app (src/client/for-app.ts,
// ov-2022): a browser that opens its runners without a statement (enrolled
// before ov-1597, or its extra touch refused) signs one with one touch, and
// what is saved is what the app then reads, by the app's own `restore` call.

import { describe, expect, it, vi } from 'vitest'

import type { Device, Granted, Passkey, Signed } from '../src/client/device'
import { forAppScreen, savedForApp } from '../src/client/for-app'
import { type PinRecord, pinKey } from '../src/client/pins'
import { b64url, restore } from '../src/client/vault'
import { type SoftPasskey, softPasskey } from './soft-passkey'

const RP = 'app.canary.farcooler.com'
const ACCOUNT = 'user_OWNER'
const HANDLE = new Uint8Array(32).fill(9)
const STUDIO: Granted = { id: 'r1', label: 'studio', user: 'owner', host_key: 'SHA256:studiohostkey', token: '', why: '' }
const BUILD: Granted = { id: 'r2', label: 'build-box', user: 'owner', host_key: 'SHA256:buildhostkey', token: '', why: '' }

async function setup(runners: Granted[] = [STUDIO], pinnedAt: Record<string, number> = {}) {
  const passkey: SoftPasskey = await softPasskey(RP)
  const device: Device = { account: ACCOUNT, passkey: { id: passkey.id, spki: passkey.spki }, runners, pinnedAt }
  const relay = { pins: [] as PinRecord[], list: 200, save: 200 }
  const call = async (route: string, body?: unknown) => {
    if (route === 'web/pins') return { status: relay.list, body: { pins: relay.pins } }
    if (relay.save !== 200) return { status: relay.save, body: { error: 'full' } }
    const { replaces, ...record } = body as PinRecord & { replaces: string[] }
    relay.pins = [{ ...record, id: record.signature }, ...relay.pins.filter(p => !replaces.includes(p.id))]
    return { status: 200, body: {} }
  }
  const shown: { title: string; detail: string; action?: { label: string; run: () => void }; cancel?: () => void }[] = []
  const last = () => shown.at(-1)!
  const sign = vi.fn((_: Passkey, challenge: Uint8Array): Promise<Signed> => passkey.sign(challenge))
  const open = vi.fn()
  const page = {
    status: (title: string, detail = '', action?: { label: string; run: () => void }, cancel?: () => void) => void shown.push({ title, detail, action, cancel }),
    device: () => device, call, rpId: RP, now: () => 5000, sign, open,
  }
  const settled = (title: string) => vi.waitFor(() => expect(last().title).toBe(title))
  /// What the app does with one touch (services/native src/account/phone.ts `usePasskey`): statements alone, no sealed copy, no PRF.
  const app = () => restore({
    async ask() {
      const challenge = crypto.getRandomValues(new Uint8Array(32))
      const s = await passkey.sign(challenge)
      return { id: passkey.id, userHandle: HANDLE, prf: null, challenge, assertion: { authenticatorData: new Uint8Array(s.authenticatorData), clientDataJSON: new Uint8Array(s.clientDataJSON), signature: new Uint8Array(s.signature) } }
    },
  }, ACCOUNT, HANDLE, [], relay.pins, RP)
  return { page, device, relay, call, last, sign, open, settled, app }
}

describe('a browser that opens its runners with no statement saved', () => {
  it('says the app lacks them, and one touch gives the app each runner and its host key', async () => {
    const { page, last, sign, open, settled, app } = await setup([STUDIO, BUILD, { ...BUILD, id: 'r3', label: 'waiting', why: 'pending' }])
    expect(await app()).toEqual({ ok: false, word: 'not_found' })
    await forAppScreen(page)
    expect(last().title).toBe('Save your runners for the app')
    expect(last().detail).toContain('studio, build-box')
    expect(last().detail).not.toContain('waiting')
    expect(sign).not.toHaveBeenCalled()
    last().action!.run()
    // Synchronously: Safari prompts only from the click itself.
    expect(sign).toHaveBeenCalledOnce()
    await settled('Your runners are ready for the app')
    const got = await app()
    expect(got.ok && got.device.runners!.map(r => [r.id, r.host_key])).toEqual([['r1', STUDIO.host_key], ['r2', BUILD.host_key]])
    expect(open).not.toHaveBeenCalled()
    last().action!.run()
    expect(open).toHaveBeenCalledOnce()
  })

  it('says it is ready without a touch once they are saved, and asks again for a runner or key added since', async () => {
    const { page, device, call, last, sign, settled } = await setup([STUDIO], { [pinKey('r1', STUDIO.host_key)]: 100 })
    await forAppScreen(page)
    last().action!.run()
    await settled('Your runners are ready for the app')
    await forAppScreen(page)
    expect(last().title).toBe('Your runners are ready for the app')
    expect(sign).toHaveBeenCalledOnce()
    // An older key kept here doesn't replace the newer one saved.
    const older = { ...device, runners: [{ ...STUDIO, host_key: 'SHA256:old' }], pinnedAt: { [pinKey('r1', 'SHA256:old')]: 50 } }
    expect(await savedForApp(call, older, RP)).toBe(true)
    expect(await savedForApp(call, { ...older, pinnedAt: { [pinKey('r1', 'SHA256:old')]: 200 } }, RP)).toBe(false)
    device.runners = [STUDIO, BUILD]
    await forAppScreen(page)
    expect(last().title).toBe('Save your runners for the app')
  })

  it('never says ready for a statement the relay changed', async () => {
    const { page, relay, last, settled } = await setup()
    await forAppScreen(page)
    last().action!.run()
    await settled('Your runners are ready for the app')
    relay.pins = relay.pins.map(p => ({ ...p, statement: p.statement.replace('SHA256:studio', 'SHA256:theirs') }))
    await forAppScreen(page)
    expect(last().title).toBe('Save your runners for the app')
  })

  it('says why it didn’t save, and leaves both ways on', async () => {
    const { page, relay, last, sign, open } = await setup()
    sign.mockRejectedValueOnce(new Error('declined'))
    await forAppScreen(page)
    last().action!.run()
    await vi.waitFor(() => expect(last().detail).toContain('didn’t get your passkey'))
    expect(last().action!.label).toBe('Use Passkey')
    last().cancel!()
    expect(open).toHaveBeenCalledOnce()
    relay.list = 503
    await forAppScreen(page)
    expect(last().title).toBe('Can’t check your runners')
    expect(last().action!.label).toBe('Try Again')
  })

  it('with no room at the relay, asks for no second touch and says what to do in the app', async () => {
    const { page, relay, last, sign, open, settled } = await setup()
    relay.save = 409
    await forAppScreen(page)
    last().action!.run()
    await settled('Your runners weren’t saved')
    expect(last().detail).toContain('use a passkey from another browser')
    expect(last().action!.label).toBe('Continue in This Browser')
    expect(last().cancel).toBeUndefined()
    last().action!.run()
    expect(open).toHaveBeenCalledOnce()
    expect(sign).toHaveBeenCalledOnce()
  })

  it('has nothing to save, and asks for no touch, in a browser that opens no runner', async () => {
    const { page, last, sign } = await setup([{ ...STUDIO, why: 'pending' }])
    await forAppScreen(page)
    expect(last().title).toBe('No runners to save yet')
    // The address bar says / by now, so the page's address is in the words.
    expect(last().detail).toContain(`open ${RP}/app again`)
    expect(last().action!.label).toBe('Continue in This Browser')
    expect(sign).not.toHaveBeenCalled()
  })
})
