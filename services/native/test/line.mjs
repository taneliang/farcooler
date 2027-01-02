// The line about the connection on one screen (screens/Connection.tsx), for the tests that say what it shows and when.

import * as words from '../src/account/words.ts'
import * as connection from '../src/connection.ts'
import { load } from './load.mjs'

/// screens/Connection.tsx's line on one screen, over the real `lateLine`: `draw` is given the source's status, and
/// the screen's topic once its list was read, and answers what the line says after that draw and its effects, or null.
/// `draw.sign()`: whether the quiet mark of a return is in its header (ov-2365).
export function lineOn({ beside = false } = {}) {
  let status, front, topics = {}, at = 0, sign = false
  const slots = [], effects = []
  const react = {
    createContext: value => ({ Provider: 'Provider', value }),
    // `SaidBeside` starts false; the other is the connection's.
    useContext: of => of.value === false ? beside : { ...connection.saidOf(status), front },
    useRef: current => slots[at++] ??= { current },
    useState: make => slots[at++] ??= [make(), () => {}],
    useReducer: () => slots[at++] ??= [0, () => {}],
    useEffect: (run, deps) => {
      const held = slots[at++] ??= {}
      if (!held.deps || deps.some((dep, i) => dep !== held.deps[i])) effects.push(() => { held.deps = deps; held.stop?.(); held.stop = run() })
    },
  }
  const { Connected } = load('src/screens/Connection.tsx', {
    react, '@react-navigation/native': { useIsFocused: () => true }, 'react-native': { StyleSheet: { create: of => of }, View: 'View' },
    '@farcooler/glacier-core/select/hooks': { useSelector: select => select({ topics }) },
    '@farcooler/glacier-core/select/kept': { keptAt: () => null, writesHeld: () => false },
    '../account/words': words, '../connection': connection, '../shared/text': { Text: 'Text' }, '../shared/theme': { space: {} },
    './header': { BelowHeader: 'BelowHeader', Clear: 'Clear', useClearOfHeader: () => false, useReadingMark: on => { sign = on } },
  })
  const render = () => {
    at = 0
    const [below] = Connected({ topic: 'needs', children: null }).props.children
    return below ? below.props.children.props.says : null
  }
  const draw = (next, list) => {
    status = next
    // As the provider remembers it.
    front = connection.saidOf(status).since ?? front
    topics = list ? { needs: list } : {}
    render()
    for (const effect of effects.splice(0)) effect()
    return render()
  }
  return Object.assign(draw, { sign: () => sign })
}
