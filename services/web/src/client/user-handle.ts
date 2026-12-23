/// The passkey's WebAuthn user handle for `account`: the same bytes every
/// time, so an authenticator replaces this account's earlier Far Cooler
/// passkey on this host rather than keeping one per enrollment. A hash, so the
/// relay's account id isn't handed to the authenticator as it is.
///
/// In a file of its own for the native app, which checks it too (ov-2022).
export async function userHandle(account: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`farcooler-web passkey ${account}`)) // platform copy: a hash's input, never shown
  return new Uint8Array(digest).slice(0, 32)
}
