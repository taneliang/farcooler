import { describe, expect, it } from 'vitest'
import { forgetPlace, placeToReopen, rememberPlace } from '../src/client/last-place'

function store() {
  const data = new Map<string, string>()
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data }
}
const at = (path: string) => new URL(path, 'https://far.example')
const any = () => true

describe('the last place (ov-1930)', () => {
  it('reopens a bare address at the last runner, page and ticket, and only then', () => {
    const s = store()
    rememberPlace(s, 'acct', 'r1', at('/?runner=r1&view=board&ticket=t9#page=board'))
    expect(placeToReopen(s, 'acct', at('/'), any)?.href).toBe('https://far.example/?runner=r1&view=board&ticket=t9#page=board')
    // A link that names a runner is never overridden; another account, or a runner that is gone or refused, starts as before.
    expect(placeToReopen(s, 'acct', at('/?runner=r2'), any)).toBeNull()
    expect(placeToReopen(s, 'other', at('/'), any)).toBeNull()
    expect(placeToReopen(s, 'acct', at('/'), id => id !== 'r1')).toBeNull()
    expect(placeToReopen(s, 'acct', at('/connect'), any)).toBeNull()
  })

  it('remembers the runner chosen last, and Sign Out forgets it', () => {
    const s = store()
    rememberPlace(s, 'acct', 'r1', at('/?runner=r1'))
    rememberPlace(s, 'acct', 'r2', at('/?runner=r2&workspace=w'))
    expect(placeToReopen(s, 'acct', at('/'), any)?.search).toBe('?runner=r2&workspace=w')
    forgetPlace(s)
    expect(placeToReopen(s, 'acct', at('/'), any)).toBeNull()
    expect(s.data.size).toBe(0)
  })

  it('ignores a damaged or mismatched record', () => {
    const s = store()
    s.setItem('fc-last-place', '{oops')
    expect(placeToReopen(s, 'acct', at('/'), any)).toBeNull()
    s.setItem('fc-last-place', JSON.stringify({ account: 'acct', runner: 'r1', href: 'https://evil.example/?runner=r1' }))
    expect(placeToReopen(s, 'acct', at('/'), any)).toBeNull()
    s.setItem('fc-last-place', JSON.stringify({ account: 'acct', runner: 'r1', href: '/?runner=r3' }))
    expect(placeToReopen(s, 'acct', at('/'), any)).toBeNull()
  })
})
