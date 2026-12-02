// A runner paired the old way, which the relay refuses for web sessions with
// 403 'not a runner', is named on Add Runner as needing its command (ov-1582).

import { describe, expect, it } from 'vitest'

import { oldPairedRunners, oldPairedWords } from '../src/client/old-paired'

const answering = (status: number, body: unknown) => async (route: string) => {
  expect(route).toBe('directory/runners/old-paired')
  return { status, body }
}

describe('old-paired runners on Add Runner', () => {
  it('lists the runners the relay names', async () => {
    const listed = await oldPairedRunners(answering(200, { runners: [{ name: 'This Mac', lastSeenAt: 5 }] }))
    expect(listed).toEqual([{ name: 'This Mac', lastSeenAt: 5 }])
  })

  it('says plainly that the runner needs the Add Runner command', () => {
    const words = oldPairedWords('This Mac')
    expect(words).toContain('This Mac')
    expect(words).toContain("can’t open it")
    expect(words).toContain('Run the command below')
  })

  it('shows nothing when the relay cannot say, or sends junk', async () => {
    expect(await oldPairedRunners(answering(500, {}))).toEqual([])
    expect(await oldPairedRunners(async () => { throw new Error('offline') })).toEqual([])
    expect(await oldPairedRunners(answering(200, { runners: [{ name: 3 }, null, { name: 'x', lastSeenAt: 1 }] }))).toEqual([{ name: 'x', lastSeenAt: 1 }])
  })
})
