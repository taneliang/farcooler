import { useState, type ReactElement } from 'react'

import { narrowPage } from '@farcooler/glacier-core/select/layout'
import { age } from '../../age'
import { boardKit } from '../../screens/board-kit'
import { Connected } from '../../screens/Connection'
import { SpaceSwitch } from '../../screens/Spaces'
import { Board } from '../../shared/Board'
import { space, type Theme } from '../../shared/theme'
import { FromList } from '../columns'
import { Stack, type Wired } from '../stack'

/// The Board's tab, kept while another screen shows.
export const useBoardTab = () => useState<string | null>(null)

export const boardScreen = ({ loaded: { words, boardWords }, connection: { source }, workspace, frame: { layout, dock }, boardTab: [boardTab, setBoardTab] }: Wired, t: Theme): ReactElement => (
  <Stack.Screen name="Board" options={{ title: words.screens.board }}>
    {() => <Connected topic={`board:${workspace}`}><FromList>{(open, opened) => (
      <Board key={workspace} workspace={workspace} title={words.screens.board} words={boardWords} kit={boardKit} age={age}
        tab={boardTab} onTab={setBoardTab} narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')} chosen={opened?.name === 'Ticket' ? opened.params?.id : null}
        above={<SpaceSwitch source={source} label={words.switchWorkspace} id="board" style={{ marginHorizontal: t.edge - space['3'] }} />}
        onOpen={id => open('Ticket', { id })} />
    )}</FromList></Connected>}
  </Stack.Screen>
)
