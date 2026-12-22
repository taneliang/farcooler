// Which of an address's places are on the runner just opened (ov-2035).

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('fc-web', () => ({}))

const { ownAddress, placeOn } = await import('../src/client/runner-place')

const STUDIO = '0199aaaa-0000-7000-8000-000000000001'
const BUILD_BOX = '0199aaaa-0000-7000-8000-000000000002'
const MAIN = '01990000-0000-7000-8000-0000000000a1'
const ELSEWHERE = '01990000-0000-7000-8000-0000000000b1'
const SHELL = '01990000-0000-7000-8000-0000000000c1'
const GONE = '01990000-0000-7000-8000-0000000000c2'
const TREE = '01990000-0000-7000-8000-0000000000d1'
const inventory = JSON.stringify({ workspaces: [{ id: MAIN, prefix: 'wo' }], worktrees: [{ id: TREE }], terminals: [{ id: SHELL }] })
const placed = (query: string) => {
  const { url, terminalGone } = placeOn(new URL(`https://app.test/${query}`), inventory)
  return [url.search + url.hash, terminalGone]
}

describe('the places a runner has', () => {
  it('leaves an address the runner has all of', () => {
    for (const query of ['', `?runner=${STUDIO}&workspace=${MAIN}&terminal=${SHELL}#page=terminals`, `?workspace=${MAIN}&worktree=${TREE}`, `?workspace=${MAIN}&view=plan#page=plan`]) {
      expect(placed(query)).toEqual([query, false])
    }
  })

  it('goes to the Board for a terminal that is gone, in the workspace it was in when that is here', () => {
    expect(placed(`?runner=${STUDIO}&workspace=${MAIN}&terminal=${GONE}#page=terminals`)).toEqual([`?runner=${STUDIO}&workspace=${MAIN}&view=board`, true])
    expect(placed(`?runner=${STUDIO}&workspace=${ELSEWHERE}&terminal=${GONE}&worktree=${ELSEWHERE}`)).toEqual([`?runner=${STUDIO}&view=board`, true])
  })

  it('drops a workspace of another runner’s, and keeps what else the address names', () => {
    expect(placed(`?workspace=${ELSEWHERE}&view=board&ticket=t9`)).toEqual(['?view=board&ticket=t9', false])
    expect(placed(`?workspace=${ELSEWHERE}&terminal=${SHELL}`)).toEqual([`?terminal=${SHELL}`, false])
  })

  it('leaves a workspace’s name that names nothing, for the page to say so', () => {
    expect(placed('?workspace=typo&view=board')).toEqual(['?workspace=typo&view=board', false])
  })
})

describe('the address a runner opens at', () => {
  afterEach(() => vi.unstubAllGlobals())
  const at = (query: string) => {
    const href = `https://app.test/${query}`
    vi.stubGlobal('location', { href })
    vi.stubGlobal('window', { location: { href }, history: { state: { exact: href } } })
  }
  const target = { id: BUILD_BOX, label: 'build-box' }

  it('is the runner alone when the page was on another', () => {
    at(`?runner=${STUDIO}&workspace=${ELSEWHERE}&terminal=${GONE}&view=board&ticket=t9#page=board`)
    expect(ownAddress(target, [])?.href).toBe(`https://app.test/?runner=${BUILD_BOX}`)
  })

  it('is the page’s own when it names this runner, by id or by name, or none', () => {
    for (const query of [`?runner=${BUILD_BOX}&view=plan`, '?runner=build-box&view=plan', '?runner=tower', '?view=plan']) {
      at(query)
      expect(ownAddress(target, [{ id: BUILD_BOX, label: 'build-box', name: 'tower' }])).toBeNull()
    }
  })
})
