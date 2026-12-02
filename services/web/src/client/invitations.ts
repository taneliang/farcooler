/// Invitations to a runner (ov-1588). An admin's "access" for a person shows
/// here as an invitation and grants nothing: the relay may remove or reduce,
/// never grant, so a person gets onto a runner only by being enrolled on it.
/// Data only, so a test loads it bare; `add-runner.ts` draws it, in words
/// from crates/client `enroll_view` (R-112).

export interface Invitation {
  runner: string
  name: string
  level: 'viewer' | 'member'
  invitedBy: string | null
}

type Call = (route: string, body: unknown) => Promise<{ status: number; body: any }>

/// The signed-in person's invitations, leaving out runners this browser
/// already opens (`opens`, by name, as the directory doesn't know which
/// runner a grant is for). Empty when there are none, or when the relay
/// can't say: the page then shows nothing rather than a guess.
export async function myInvitations(call: Call, opens: string[] = []): Promise<Invitation[]> {
  const answer = await call('directory/runners/invitations/mine', {}).catch(() => null)
  if (answer?.status !== 200 || !Array.isArray(answer.body?.invitations)) return []
  const open = new Set(opens.map(name => name.trim()))
  return (answer.body.invitations as unknown[]).flatMap(row => {
    const { runner, name, level, invitedBy } = (row ?? {}) as Partial<Invitation>
    if (typeof runner !== 'string' || typeof name !== 'string' || (level !== 'viewer' && level !== 'member')) return []
    if (open.has(name.trim())) return []
    return [{ runner, name, level, invitedBy: typeof invitedBy === 'string' ? invitedBy : null }]
  })
}

/// Decline one: it goes at once, and was never access to take away.
export async function declineInvitation(call: Call, account: string, invitation: Invitation): Promise<boolean> {
  const answer = await call('directory/runners/invitations/remove', { runner: invitation.runner, user: account }).catch(() => null)
  return answer?.status === 200
}
