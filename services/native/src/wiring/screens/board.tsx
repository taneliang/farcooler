import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement } from 'react'
import type { SearchBarCommands } from 'react-native-screens'

import { searches } from '@farcooler/glacier-core/select/navigation'
import { age } from '../../age'
import { boardKit } from '../../screens/board-kit'
import { Connected } from '../../screens/Connection'
import { useHeader } from '../../screens/header'
import { keysHere } from '../../screens/keys-here'
import { useOnShow } from '../../screens/on-show'
import { Board } from '../../shared/Board'
import { useTheme } from '../../shared/theme'
import { SpotAt } from '../spot-at'
import { Stack, type Wired } from '../stack'
import { spaceOf } from '../whose'

/// The Board's tab in each workspace, kept while another screen or another workspace shows.
export const useBoardTabs = (had: Readonly<Record<string, string | null>>) => useState(had)

/// The Board with the system's own search field in its header (ov-2208), on both systems. The words are held here, so
/// they stay while a result is open. Each workspace's are its own (ov-2246): `had` is what was searched there, and `keep` is
/// told of it. The field is the page's, which is one for them all, so it is given the words as another shows.
function Searched({ had, keep, ...props }: Omit<ComponentProps<typeof Board>, 'query'> & { had(): string; keep(query: string): void }): ReactElement {
  const t = useTheme()
  const { workspace } = props
  const [typed, setTyped] = useState(() => ({ workspace, query: had() }))
  const query = typed.workspace === workspace ? typed.query : had()
  const now = useRef({ workspace, keep })
  now.current = { workspace, keep }
  const [setQuery] = useState(() => (query: string): void => { now.current.keep(query); setTyped({ workspace: now.current.workspace, query }) })
  const placeholder = props.words.search
  // ⌘F comes to this field (ov-2262).
  const field = useRef<SearchBarCommands>(null!)
  const shown = useOnShow()
  // As it is made with words kept from before, and as another workspace shows with other words.
  const inField = useRef('')
  useLayoutEffect(() => {
    if (inField.current === query) return
    inField.current = query
    if (query) field.current?.setText(query)
    else field.current?.clearText()
  }, [query])
  useEffect(() => {
    if (!shown) return
    const search = keysHere.search = { focus: () => field.current?.focus() }
    return () => { if (keysHere.search === search) { keysHere.search = null; keysHere.searching(false) } }
  }, [shown])
  useHeader(useMemo(() => ({
    headerSearchBarOptions: {
      ref: field,
      placeholder,
      onFocus: () => keysHere.searching(true),
      onBlur: () => keysHere.searching(false),
      onChangeText: event => { inField.current = event.nativeEvent.text; setQuery(event.nativeEvent.text) },
      // Cancel on iOS, and the field closed on Android: neither is sure to say the words went.
      onCancelButtonPress: () => { inField.current = ''; setQuery('') },
      onClose: () => { inField.current = ''; setQuery('') },
      autoCapitalize: 'none',
      // iOS: in the header and always there, over results that can be read and tapped.
      placement: 'stacked', hideWhenScrolling: false, obscureBackground: false, hideNavigationBar: false,
      // Android's field takes its colors from the app's theme only when told.
      textColor: t.text, hintTextColor: t.textMuted, headerIconColor: t.text,
    },
  }), [placeholder, t, setQuery]))
  return <Board key={props.workspace} {...props} query={query} />
}

export const boardScreen = (app: Wired): ReactElement => {
  const { loaded: { words, boardWords }, workspace, frame: { columns }, place: { open, place, row, read, note }, boardTabs: [tabs, setTabs] } = app
  const chosen = columns && place === 'board' && open?.item.kind === 'ticket' ? open.item.id : null
  return (
    <Stack.Screen name="Board" options={{ title: words.screens.board }}>
      {() => <Connected topic={`board:${workspace}`}>
        <SpotAt app={app} list="board"><Searched had={() => read().spaces[workspace]?.typed.search ?? ''} keep={query => note(s => searches(s, workspace, query))} workspace={workspace} title={words.screens.board} words={boardWords} kit={boardKit} age={age} tab={tabs[workspace] ?? null} onTab={tab => setTabs(was => ({ ...was, [workspace]: tab }))} narrow chosen={chosen}
          above={spaceOf(app, 'board')} onOpen={id => row({ kind: 'ticket', id })} /></SpotAt>
      </Connected>}
    </Stack.Screen>
  )
}
