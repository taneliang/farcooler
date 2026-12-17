// A runner paired the old way, which the relay refuses for web sessions with
// 403 'not a runner', is named on the runners screen as needing its command (ov-1582).

import { describe, expect, it } from 'vitest'

import { oldPairedRunners, oldPairedWords } from '../src/client/old-paired'

const answering = (status: number, body: unknown) => async (route: string) => {
  expect(route).toBe('directory/runners/old-paired')
  return { status, body }
}

describe('old-paired runners on the runners screen', () => {
  it('lists the runners the relay names', async () => {
    const listed = await oldPairedRunners(answering(200, { runners: [{ name: 'This Mac', lastSeenAt: 5 }] }))
    expect(listed).toEqual([{ name: 'This Mac', lastSeenAt: 5 }])
  })

  it('says plainly that the runner needs a command, and where to get it', () => {
    const words = oldPairedWords('This Mac')
    expect(words).toContain('This Mac')
    expect(words).toContain("can’t open it")
    expect(words).toContain('Open it here to get the command that This Mac runs')
  })

  it('shows nothing when the relay cannot say, or sends junk', async () => {
    expect(await oldPairedRunners(answering(500, {}))).toEqual([])
    expect(await oldPairedRunners(async () => { throw new Error('offline') })).toEqual([])
    expect(await oldPairedRunners(answering(200, { runners: [{ name: 3 }, null, { name: 'x', lastSeenAt: 1 }] }))).toEqual([{ name: 'x', lastSeenAt: 1 }])
  })
})
