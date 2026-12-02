// An admin's "access" for a person shows on Add Runner as an invitation, and
// grants nothing (ov-1588). Its words are crates/client `enroll_view`'s.

import { describe, expect, it } from 'vitest'

import { declineInvitation, myInvitations } from '../src/client/invitations'

const answering = (status: number, body: unknown) => async (route: string) => {
  expect(route).toBe('directory/runners/invitations/mine')
  return { status, body }
}

const studio = { runner: 'r1', name: 'Studio', level: 'member' as const, invitedBy: 'alice@example.test' }

describe('invitations on Add Runner', () => {
  it('lists the ones the relay names', async () => {
    expect(await myInvitations(answering(200, { invitations: [{ ...studio, invitedAt: 5 }] }))).toEqual([studio])
  })

  it('leaves out a runner this browser already opens', async () => {
    expect(await myInvitations(answering(200, { invitations: [studio] }), ['Studio '])).toEqual([])
  })

  it('shows nothing when the relay cannot say, or sends junk', async () => {
    expect(await myInvitations(answering(500, {}))).toEqual([])
    expect(await myInvitations(async () => { throw new Error('offline') })).toEqual([])
    const junk = [{ runner: 1, name: 'x', level: 'member' }, null, { runner: 'r', name: 'y', level: 'admin' }, { runner: 'r', name: 'z', level: 'viewer' }]
    expect(await myInvitations(answering(200, { invitations: junk }))).toEqual([{ runner: 'r', name: 'z', level: 'viewer', invitedBy: null }])
  })

  it('declines as the person themselves', async () => {
    const sent: unknown[] = []
    const ok = await declineInvitation(async (route, body) => {
      sent.push([route, body])
      return { status: 200, body: { ok: true } }
    }, 'carol', studio)
    expect(ok).toBe(true)
    expect(sent).toEqual([['directory/runners/invitations/remove', { runner: 'r1', user: 'carol' }]])
  })
})
