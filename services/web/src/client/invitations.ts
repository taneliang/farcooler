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

/// An admin's side (ov-1588): one runner's invitations, as the Account sheet
/// lists them on its row.
export interface Invited {
  user: string
  email: string | null
  level: 'viewer' | 'member'
}

export interface Teammate {
  user: string
  email: string | null
}

/// The runner's invitations and who else in its team could be invited, or
/// null when the relay can't say, so the sheet says so rather than showing an
/// empty list as if it were true.
export async function runnerInvitations(call: Call, runner: string): Promise<{ invited: Invited[]; teammates: Teammate[] } | null> {
  const answer = await call('directory/runners/invitations/list', { runner }).catch(() => null)
  if (answer?.status !== 200 || !Array.isArray(answer.body?.invitations) || !Array.isArray(answer.body?.teammates)) return null
  const email = (value: unknown) => (typeof value === 'string' && value.trim() ? value : null)
  const invited = (answer.body.invitations as unknown[]).flatMap((row): Invited[] => {
    const { user, level, email: e } = (row ?? {}) as Record<string, unknown>
    if (typeof user !== 'string' || (level !== 'viewer' && level !== 'member')) return []
    return [{ user, email: email(e), level }]
  })
  const teammates = (answer.body.teammates as unknown[]).flatMap(row => {
    const { user, email: e } = (row ?? {}) as Record<string, unknown>
    return typeof user === 'string' ? [{ user, email: email(e) }] : []
  })
  return { invited, teammates }
}

/// Invite a teammate. It grants nothing; the relay checks the asker may.
export async function invite(call: Call, runner: string, user: string, level: 'viewer' | 'member'): Promise<boolean> {
  const answer = await call('directory/runners/invitations/create', { runner, user, level }).catch(() => null)
  return answer?.status === 200
}

/// Take one back: it goes at once.
export async function takeBack(call: Call, runner: string, user: string): Promise<boolean> {
  const answer = await call('directory/runners/invitations/remove', { runner, user }).catch(() => null)
  return answer?.status === 200 || answer?.status === 404
}
