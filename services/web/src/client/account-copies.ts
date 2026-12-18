import type { Vault } from './vault'

/// How many of `devices` (`directory/me`'s) are web passkeys still on the
/// account: an sk-ecdsa Key A, which only a passkey has here.
export function passkeyDevices(devices: unknown): number {
  if (!Array.isArray(devices)) return 0
  return devices.filter(d => typeof d?.keyA === 'string' && d.keyA.startsWith('sk-ecdsa-sha2-nistp256@openssh.com ') && d.state !== 'revoked').length
}

/// The account's sealed copies, or none when the relay has none or can't say.
export async function listCopies(relayRaw: (route: string) => Promise<any>): Promise<Vault[]> {
  const answer = await relayRaw('web/vault').catch(() => null)
  const vaults = answer?.status === 200 ? answer.body?.vaults : null
  return Array.isArray(vaults) ? vaults.filter(v => typeof v?.credential === 'string' && typeof v?.sealed === 'string' && typeof v?.uv === 'boolean') : []
}
