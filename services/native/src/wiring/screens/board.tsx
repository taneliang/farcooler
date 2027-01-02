import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactElement } from 'react'
import type { SearchBarCommands } from 'react-native-screens'

import { searches } from '@farcooler/glacier-core/select/navigation'
import { age } from '../../age'
import { MAC } from '../../mac/is'
import { boardKit } from '../../screens/board-kit'
import { ListRoom } from '../../screens/column'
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

/// What is in the system's search field, and what should be. The header makes the field after the page that asks for it, so
/// words from before wait for it. Its answers are native ones: nothing says what it holds but what was last put or typed.
function useField(query: string) {
  const [field] = useState(() => {
    let bar: SearchBarCommands | null = null, holds = '', wants = ''
    const put = (): void => {
      if (!bar || holds === wants) return
      holds = wants
      if (wants) bar.setText(wants)
      else bar.clearText()
    }
    return {
      /// The header's: it is set as the field is made, and as it is drawn again.
      ref: { get current() { return bar }, set current(made: SearchBarCommands | null) { bar = made; put() } },
      want(query: string): void { wants = query; put() },
      typed(query: string): void { holds = wants = query },
      /// Android makes its field only as the bar's menu is, and drops words it is given before.
      opened(): void { if (holds) bar?.setText(holds) },
    }
  })
  useLayoutEffect(() => field.want(query), [field, query])
  return field
}

/// The Board with the system's own search field in its header (ov-2208), on both systems. The words are held here, so
/// they stay while a result is open. Each workspace's are its own (ov-2246): `had` is what was searched there, and `keep` is
/// told of it. The field is the page's, one for them all, so this stays as another workspace shows: only the list in it
/// (`SpotAt`) is made anew.
function Searched({ app, had, keep, ...props }: Omit<ComponentProps<typeof Board>, 'query'> & { app: Wired; had(): string; keep(query: string): void }): ReactElement {
  const t = useTheme()
  const { workspace } = props
  const [typed, setTyped] = useState(() => ({ workspace, query: had() }))
  const query = typed.workspace === workspace ? typed.query : had()
  const now = useRef({ workspace, keep })
  now.current = { workspace, keep }
  const field = useField(query)
  const [setQuery] = useState(() => (query: string): void => { field.typed(query); now.current.keep(query); setTyped({ workspace: now.current.workspace, query }) })
  const placeholder = props.words.search
  const shown = useOnShow()
  useEffect(() => {
    if (!shown) return
    // ⌘F comes to this field (ov-2262).
    const search = keysHere.search = { focus: () => field.ref.current?.focus() }
    return () => { if (keysHere.search === search) { keysHere.search = null; keysHere.searching(false) } }
  }, [shown, field])
  useHeader(useMemo(() => ({
    headerSearchBarOptions: {
      ref: field.ref,
      placeholder,
      onFocus: () => keysHere.searching(true),
      onBlur: () => keysHere.searching(false),
      onOpen: field.opened,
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
  }), [placeholder, t, field, setQuery]))
  // A table wherever there is room for two columns, and in a Mac's narrow window too (ov-2357).
  const room = useContext(ListRoom), { width } = app.frame
  const table = useMemo(() => room ?? (MAC ? { width, beside: false } : undefined), [room, MAC && width])
  return <SpotAt app={app} list="board"><Board key={workspace} {...props} table={table} query={query} /></SpotAt>
}

export const boardScreen = (app: Wired): ReactElement => {
  const { loaded: { words, boardWords }, workspace, frame: { columns }, place: { open, place, row, read, note }, boardTabs: [tabs, setTabs] } = app
  const chosen = columns && place === 'board' && open?.item.kind === 'ticket' ? open.item.id : null
  return (
    <Stack.Screen name="Board" options={{ title: words.screens.board }}>
      {() => <Connected topic={`board:${workspace}`}>
        <Searched app={app} had={() => read().spaces[workspace]?.typed.search ?? ''} keep={query => note(s => searches(s, workspace, query))} workspace={workspace} title={words.screens.board} words={boardWords} kit={boardKit} age={age} tab={tabs[workspace] ?? null} onTab={tab => setTabs(was => ({ ...was, [workspace]: tab }))} narrow chosen={chosen}
          above={spaceOf(app, 'board')} onOpen={id => row({ kind: 'ticket', id })} />
      </Connected>}
    </Stack.Screen>
  )
}
