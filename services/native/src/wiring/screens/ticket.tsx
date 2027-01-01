import { useState, type ReactElement, type ReactNode } from 'react'

import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { needOf, notTakenIn } from '@farcooler/glacier-core/select/needs'
import { landingRowOf } from '@farcooler/glacier-core/select/landings'
import { originOf } from '../../runner/choice'
import { AboveKeyboard } from '../../screens/above-keyboard'
import { Connected } from '../../screens/Connection'
import { TicketScreen } from '../../screens/TicketScreen'
import { SpotAt } from '../spot-at'
import { Stack, type Screens, type Wired } from '../stack'
import { Landing } from './landings'
import { Question } from './needs'

export const ticketScreen = (app: Wired): ReactElement => (
  <Stack.Screen name="Ticket" options={{ title: 'Ticket' }}>
    {({ navigation, route: { params } }) => <AboveKeyboard><Connected topic={`ticket:${params.id}`}><SpotAt app={app} ticket={params.id}>
      <Page key={params.id} app={app} {...params} onTitle={(title, large) => navigation.setOptions({ ...(title !== undefined && { title }), headerLargeTitleEnabled: large })} />
    </SpotAt></Connected></AboveKeyboard>}
  </Stack.Screen>
)

/// The one page a ticket has, whatever it was opened from (docs/app-navigation.md). The question it was opened for, or the
/// one being replied to, is at its top, or else the landing it was opened from.
function Page({ app, id, tab, agent, ask, landing, onTitle }: Screens['Ticket'] & { app: Wired; onTitle(title: string | undefined, large: boolean): void }): ReactNode {
  const { loaded: { words, ticketWords, rules }, connection: { source }, pages, frame: { narrow }, place: { part } } = app
  const { actions, store } = useGlacier()
  const [replies, setReplies] = useState<string | null>(null)
  // One that was answered has left the page with the list.
  const asked = useSelector(state => [replies, ask].find(each => each && needOf(each)(state)) ?? null)
  const landed = useSelector(state => !!landing && !!landingRowOf(landing)(state))
  return <TicketScreen ticket={id} tab={tab ?? null} agent={agent ?? null} onTab={part} onTitle={onTitle} words={ticketWords} thread={words.thread} rules={rules}
    runner={pages} runnerName={source ? originOf(source.address) ?? source.address : 'the stand-in runner'} narrow={narrow} notTaken={notTakenIn(words.needs)}
    asked={asked} over={asked ? <Question key={asked} app={app} id={asked} replies={asked === replies} /> : landed && <Landing key={landing} app={app} id={landing!} />}
    onReply={need => { actions.reply(need.id, store.read().ui.replies[need.id] ?? ''); setReplies(need.id) }} />
}
