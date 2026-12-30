import { useMemo, useState, type ComponentProps, type ReactElement } from 'react'

import { narrowPage } from '@farcooler/glacier-core/select/layout'
import { age } from '../../age'
import { boardKit } from '../../screens/board-kit'
import { Connected } from '../../screens/Connection'
import { useHeader } from '../../screens/header'
import { SpaceSwitch } from '../../screens/Spaces'
import { Board } from '../../shared/Board'
import { space, useTheme, type Theme } from '../../shared/theme'
import { FromList } from '../columns'
import { Stack, type Wired } from '../stack'

/// The Board's tab, kept while another screen shows.
export const useBoardTab = () => useState<string | null>(null)

/// The Board with the system's own search field in its header (ov-2208), on both systems. The words are held here, so
/// they stay while a result is open, and go on searching whichever workspace shows.
function Searched(props: Omit<ComponentProps<typeof Board>, 'query'>): ReactElement {
  const t = useTheme()
  const [query, setQuery] = useState('')
  const placeholder = props.words.search
  useHeader(useMemo(() => ({
    headerSearchBarOptions: {
      placeholder,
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

export const boardScreen = ({ loaded: { words, boardWords }, connection: { source }, workspace, frame: { layout, dock }, boardTab: [boardTab, setBoardTab] }: Wired, t: Theme): ReactElement => (
  <Stack.Screen name="Board" options={{ title: words.screens.board }}>
    {() => <Connected topic={`board:${workspace}`}><FromList>{(open, opened) => (
      <Searched workspace={workspace} title={words.screens.board} words={boardWords} kit={boardKit} age={age}
        tab={boardTab} onTab={setBoardTab} narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')} chosen={opened?.name === 'Ticket' ? opened.params?.id : null}
        above={<SpaceSwitch source={source} label={words.switchWorkspace} id="board" style={{ marginHorizontal: t.edge - space['3'] }} />}
        onOpen={id => open('Ticket', { id })} />
    )}</FromList></Connected>}
  </Stack.Screen>
)
