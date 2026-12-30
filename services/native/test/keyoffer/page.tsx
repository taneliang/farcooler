/// The key offer and the Runner page in a browser (ov-2224), for key-offer-page.test.mjs: the offer over a stand-in
/// phone whose nearest key changes runner, and the runner's page over a stand-in connection.

import { createRoot } from 'react-dom/client'
import { Text, View } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import { GlacierContext, type Glacier } from '@farcooler/glacier-core/select/hooks'
import type { Phone } from '../../src/account/phone'
import type { RunnerSource } from '../../src/runner/source'
import { KeyOffer } from '../../src/screens/KeyOffer'
import { Runner } from '../../src/screens/Runner'

const held = (id: string) => ({ runner: { id, label: id }, key: { fingerprint: id, expiresAt: Date.now() + 3_600_000, notices: true } })
let keys = [held('attic')]
let changed = (): void => {}
const phone = {
  get held() { return keys }, runners: [], opensNotices: false,
  onChange: (heard: () => void) => { changed = heard; return () => {} },
} as unknown as Phone

let fail = (_: Error): void => {}
const source = {
  address: 'studio', status: { state: 'live', workspaces: [] }, onStatus: () => () => {},
  renew: () => new Promise<void>((_, no) => { fail = no }),
} as unknown as RunnerSource

/// `current` is whichever runner the offer is about, so a press renews it here.
function Offered({ current }: { current: string }) {
  return <KeyOffer phone={phone} older current={current} source={source} onRenew={() => {}}><Text>under it</Text></KeyOffer>
}

const errors: string[] = []
window.addEventListener('error', e => errors.push(String(e.error?.stack ?? e.message)))
const frame = (): Promise<unknown> => new Promise(done => requestAnimationFrame(done))
async function until<T>(what: string, look: () => T | null | undefined | false): Promise<T> {
  for (const end = performance.now() + 8000; performance.now() < end; await frame()) {
    const at = look()
    if (at) return at
  }
  throw new Error(`never: ${what}; ${document.body.innerHTML.slice(0, 600)}; ${errors.join()}`)
}
const at = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`)
const offer = () => ({ words: at('key-offer')!.innerText, said: at('key-renew-said')?.innerText ?? null, disabled: at('key-renew')!.getAttribute('aria-disabled') })
const move = (to: string): Promise<unknown> => { keys = [held(to)]; changed(); return until(`${to}'s offer`, () => at('key-offer')?.innerText.includes(to)) }

async function walk(show: (current: string) => void): Promise<object> {
  await until('the offer', () => at('key-renew'))
  await frame(); await frame()
  at('key-renew')!.click()
  await until('at work', () => at('key-renew')!.getAttribute('aria-disabled'))
  // Another runner's takes its place while the first is still being renewed, and again after it failed.
  await move('cellar'); show('cellar')
  const atWork = offer()
  await move('attic'); show('attic')
  await frame(); await frame()
  at('key-renew')!.click()
  await until('at work', () => at('key-renew')!.getAttribute('aria-disabled'))
  fail(new Error('passkey_declined'))
  const failed = await until('why not', () => at('key-renew-said') && offer())
  await move('loft')
  const moved = offer()
  return { atWork, failed, moved, live: at('runner-said')!.getAttribute('aria-live') }
}

const say = (type: string, data: object): void => (window as unknown as { ReactNativeWebView: { postMessage(m: string): void } }).ReactNativeWebView.postMessage(JSON.stringify({ type, data }))
const root = createRoot(document.body.appendChild(document.createElement('div')))
const glacier = { clock: { onMinute: () => () => {} } } as unknown as Glacier
const show = (current: string): void => root.render(
  <SafeAreaProvider><GlacierContext.Provider value={glacier}>
    <Offered current={current} />
    <View style={{ height: 300 }}><Runner source={source} onConnect={() => {}} /></View>
  </GlacierContext.Provider></SafeAreaProvider>,
)
show('attic')
walk(show).then(said => say('walked', { said }), (e: Error) => say('failed', { why: e.stack }))
