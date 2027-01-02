// A file dropped on a chat waits beside its message box (ov-2311, src/mac/hands.tsx). The drop itself is MacHand.swift's,
// which only a Mac build compiles: scripts/mac-hands.mjs drops one.

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { load } from './load.mjs'

/// As much of React as these two components use. Effects run as they are drawn.
function drawn({ mac = true } = {}) {
  const attached = [], said = []
  let slots, at, chat = null
  const next = first => { const i = at++; if (!(i in slots)) slots[i] = first(); return i }
  const react = {
    createContext: value => { const made = { value, Provider: null }; made.Provider = made; return made },
    useContext: () => chat,
    useCallback: made => slots[next(() => made)],
    useRef: value => slots[next(() => ({ current: value }))],
    useState: value => { const i = next(() => value), own = slots; return [own[i], to => { own[i] = typeof to === 'function' ? to(own[i]) : to }] },
    useEffect: run => { const i = next(() => null), own = slots; own[i]?.(); own[i] = run() ?? null },
  }
  const { useTake } = load('src/screens/taken.ts', {
    react, './pick': { picked: (uri, name) => ({ name, drop() {} }) },
    '@farcooler/glacier-core/select/hooks': { useGlacier: () => ({ actions: { attach: async (key, files) => attached.push([key, ...files.map(file => file.name)]), draft: (key, what) => said.push([key, what]) } }) },
  })
  const { FilesIn, FilesOver } = load('src/mac/hands.tsx', {
    react, 'react-native': { StyleSheet: {}, View: 'View' },
    '../../modules/fc-device/mac-hand': { MacHand: mac ? 'MacHand' : null },
    '../screens/taken': { useTake },
  })
  const part = Of => { const own = []; return props => { slots = own; at = 0; return Of(props) } }
  return { page: part(FilesOver), box: part(FilesIn), into: join => { chat = join }, attached, said }
}
const file = name => ({ uri: `file:///${name}`, name, type: 'text/plain', size: 1 })
const settled = () => new Promise(done => setImmediate(done))

test('what is dropped on the chat goes to its message box, while that takes files', async () => {
  const { page, box, into, attached, said } = drawn()
  const chat = () => page({ children: 'the chat' })
  const hand = () => chat().props.children.props
  assert.equal(hand().drop, false)
  assert.equal(hand().box, undefined, 'paste and the text view are the box’s own to answer')
  into(chat().props.value)
  const own = box({ draftKey: 'w1', on: true, children: 'the box' })
  assert.equal(own.props.box, true)
  assert.equal(hand().drop, true)
  hand().onFiles({ nativeEvent: { files: [file('a.txt')], unreadable: 1 } })
  await settled()
  assert.deepEqual(attached, [['w1', 'a.txt']])
  assert.deepEqual(said, [['w1', { notAttached: 'unreadable' }]])
  // Another draft in the same box has them from then on, and a box that takes none leaves the chat with nowhere to put them.
  box({ draftKey: 'w2', on: true })
  hand().onFiles({ nativeEvent: { files: [file('b.txt')], unreadable: 0 } })
  await settled()
  assert.deepEqual(attached.at(-1), ['w2', 'b.txt'])
  box({ draftKey: 'w2', on: false })
  assert.equal(hand().drop, false)
})

test('a phone draws the chat with nothing round it', () => {
  assert.equal(drawn({ mac: false }).page({ children: 'the chat' }), 'the chat')
})
