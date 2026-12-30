import type { ReactElement } from 'react'

import { narrowPage } from '@farcooler/glacier-core/select/layout'
import { notTakenIn } from '@farcooler/glacier-core/select/needs'
import { originOf } from '../../runner/choice'
import { AboveKeyboard } from '../../screens/above-keyboard'
import { Connected } from '../../screens/Connection'
import { TicketScreen } from '../../screens/TicketScreen'
import { Stack, type Wired } from '../stack'

export const ticketScreen = ({ loaded: { words, ticketWords, rules }, connection: { source }, pages, frame: { layout, dock }, question, opening: { replyTo, openNeed } }: Wired): ReactElement => (
  <Stack.Screen name="Ticket" options={{ title: 'Ticket' }}>
    {({ navigation, route: { key, params } }) => <AboveKeyboard><Connected topic={`ticket:${params.id}`}><TicketScreen key={params.id} ticket={params.id} tab={params.tab ?? null} agent={params.agent ?? null}
      onTab={(tab, agent) => navigation.setParams({ tab: tab ?? undefined, ...(agent === undefined ? {} : { agent }) })}
      onTitle={(title, large) => navigation.setOptions({ ...(title !== undefined && { title }), headerLargeTitleEnabled: large })} words={ticketWords} thread={words.thread} rules={rules} runner={pages} runnerName={source ? originOf(source.address) ?? source.address : 'the stand-in runner'}
      narrow={narrowPage(layout, dock !== null ? 'docked' : 'takeover')} notTaken={notTakenIn(words.needs)} onAsks={asking => question.say(key, { asking })} onPrimary={primary => question.say(key, { primary })}
      onReply={need => { replyTo(need.id); openNeed(need.id) }} /></Connected></AboveKeyboard>}
  </Stack.Screen>
)
