import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement } from 'react'
import type { SearchBarCommands } from 'react-native-screens'

import { age } from '../../age'
import { boardKit } from '../../screens/board-kit'
import { Connected } from '../../screens/Connection'
import { useHeader } from '../../screens/header'
import { keysHere } from '../../screens/keys-here'
import { useOnShow } from '../../screens/on-show'
import { Board } from '../../shared/Board'
import { useTheme, type Theme } from '../../shared/theme'
import { spaceOf } from '../chat'
import { Stack, type Wired } from '../stack'

/// The Board's tab, kept while another screen shows.
export const useBoardTab = () => useState<string | null>(null)

/// The Board with the system's own search field in its header (ov-2208), on both systems. The words are held here, so
/// they stay while a result is open, and go on searching whichever workspace shows.
function Searched(props: Omit<ComponentProps<typeof Board>, 'query'>): ReactElement {
  const t = useTheme()
  const [query, setQuery] = useState('')
  const placeholder = props.words.search
  // ⌘F comes to this field (ov-2262).
  const field = useRef<SearchBarCommands>(null!)
  const shown = useOnShow()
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
      onChangeText: event => setQuery(event.nativeEvent.text),
      // Cancel on iOS, and the field closed on Android: neither is sure to say the words went.
      onCancelButtonPress: () => setQuery(''),
      onClose: () => setQuery(''),
      autoCapitalize: 'none',
      // iOS: in the header and always there, over results that can be read and tapped.
      placement: 'stacked', hideWhenScrolling: false, obscureBackground: false, hideNavigationBar: false,
      // Android's field takes its colors from the app's theme only when told.
      textColor: t.text, hintTextColor: t.textMuted, headerIconColor: t.text,
    },
  }), [placeholder, t]))
  return <Board key={props.workspace} {...props} query={query} />
}

export const boardScreen = (app: Wired, t: Theme): ReactElement => {
  const { loaded: { words, boardWords }, workspace, frame: { columns }, place: { open, place, row }, boardTab: [boardTab, setBoardTab] } = app
  const chosen = columns && place === 'board' && open?.item.kind === 'ticket' ? open.item.id : null
  return (
    <Stack.Screen name="Board" options={{ title: words.screens.board }}>
      {() => <Connected topic={`board:${workspace}`}>
        <Searched workspace={workspace} title={words.screens.board} words={boardWords} kit={boardKit} age={age} tab={boardTab} onTab={setBoardTab} narrow chosen={chosen}
          above={spaceOf(app, 'board', t.edge)} onOpen={id => row({ kind: 'ticket', id })} />
      </Connected>}
    </Stack.Screen>
  )
}
