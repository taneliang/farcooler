/// The Mac's first open (ov-2302). With no runner in use the other platforms draw the app over the stand-in runner's
/// lists, which on a Mac opened for work reads as the owner's own. So a Mac asks for a sign-in first
/// (screens/Welcome.tsx), and shows sample data only where it is asked for there, saying so on every screen
/// (screens/SampleData.tsx). Signed in with no runner chosen would show the same lists, so it is asked there too.
///
/// No React Native here: the Node tests run these as App.tsx does.

/// `phone`: who is signed in, or null. `sample`: what `asking` said when sample data was asked for.
export interface Opening {
  mac: boolean
  /// The launch address in use (runner/choice.ts), and whether an account's runner is.
  address: string | null
  remote: boolean
  phone: object | null
  sample: Sample | null
  /// A test build's launch that names the screen to open (test-setup/on.tsx): its pictures are of the stand-in's lists.
  run: boolean
}

/// Sample data was asked for by whoever was signed in then, if anyone.
export interface Sample { by: object | null }
export const asking = (phone: object | null): Sample => ({ by: phone })

/// What is still held of it under `phone`: signing in or out drops it for good, or signing back out would bring the
/// sample lists up unasked. App.tsx stores this on every change.
export const lasting = (sample: Sample | null, phone: object | null): Sample | null => sample?.by === phone ? sample : null

/// Still asked for.
export const sampling = ({ phone, sample }: Pick<Opening, 'phone' | 'sample'>): boolean => sample !== null && sample.by === phone

export const welcomes = (now: Opening): boolean => now.mac && now.address === null && !now.remote && !now.run && !sampling(now)

/// The one press Return makes: sign in; signed in, use the passkey until it has given a runner, and then open the first.
export type Next = { kind: 'sign-in' } | { kind: 'passkey' } | { kind: 'runner'; id: string }
export const next = (phone: object | null, runners: readonly { id: string }[] | null): Next =>
  !phone ? { kind: 'sign-in' } : runners?.length ? { kind: 'runner', id: runners[0]!.id } : { kind: 'passkey' }

/// Return, as a key command of the system's (ios/Keys.swift): the menu bar's, under `menu`.
export const returnKeys = (title: string | null): string => JSON.stringify(title === null ? []
  : [{ id: 'welcome', input: 'return', mods: [], menu: 'go', title, enabled: true, typing: false }])
