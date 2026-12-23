/// The local test setup, on the computer the device is plugged into or the
/// emulator runs on: `adb reverse tcp:8787 tcp:8787` makes the phone's own
/// 127.0.0.1 the computer's (ov-1965), which 10.0.2.2, the emulator's alias,
/// never is on a phone. A test build's updates still come from 10.0.2.2 (test-build.js).
const LOCAL = 'http://127.0.0.1:8787'

export async function post(path: string, body: unknown): Promise<any> {
  const res = await fetch(`${LOCAL}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json()
  if (!res.ok) throw new Error(json.error ?? res.statusText)
  return json
}
export const note = (what: string, detail: object) => post('/note', { what, ...detail }).catch(() => {})
