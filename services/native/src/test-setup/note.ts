import { Platform } from 'react-native'

import { FcDevice } from '../../modules/fc-device'

/// Whether the local test setup can be there. Never on a real iPhone: nothing
/// makes its 127.0.0.1 the computer's, so what answers there is another app,
/// and a test build can reach one over TestFlight (ov-2053). A Mac's own is the computer (ov-2260).
export const COMPUTER = Platform.OS !== 'ios' || FcDevice.simulator === true || Platform.isMacCatalyst

/// The local test setup, on the computer the device is plugged into or the
/// emulator runs on: `adb reverse tcp:8787 tcp:8787` makes the phone's own
/// 127.0.0.1 the computer's (ov-1965), which 10.0.2.2, the emulator's alias,
/// never is on a phone. A test build's updates still come from 10.0.2.2 (test-build.js).
const LOCAL = 'http://127.0.0.1:8787'

export async function post(path: string, body: unknown): Promise<any> {
  if (!COMPUTER) throw new Error('no computer to ask: this is a real iPhone')
  const res = await fetch(`${LOCAL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error ?? res.statusText)
  return json
}
export const note = (what: string, detail: object) => post('/note', { what, ...detail }).catch(() => {})
