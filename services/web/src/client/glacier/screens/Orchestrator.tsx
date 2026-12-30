/// The orchestrator pane (ov-1743), inside the frame's pane (ov-1742), as
/// ov-1751's orchestrator page draws it in five states:
///
/// - talking: the thread, the composer waiting;
/// - an agent working: a live line per started agent, and the faint last line
///   saying what the orchestrator is doing, with Send become Stop;
/// - a question: the one filled card, answered here or on Needs you;
/// - a landing: one line that opens Landings;
/// - first run: what it does in two sentences, and three asks.
///
/// What it reads is the store's (the thread, the agents, Needs you, the
/// landings), through selectors; what it sends goes through actions. The
/// words are the core's (`ThreadWords`).
///
/// Files chosen, pasted or dropped anywhere on the pane wait above the box and
/// go with the message (ov-1895); a message can be files alone.
///
/// Everything it draws and writes to is `workspace`'s. What is typed is the
/// store's, by workspace, not the component's: folding the pane unmounts it.

import { useCallback, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'

import { Button, IconButton } from '../../ui'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { Entity } from '@farcooler/glacier-core/protocol/messages'
import type { Refusal } from '@farcooler/glacier-core/store/store'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { seatOf } from '@farcooler/glacier-core/select/agents'
import { orchestratorHeld, orchestratorTerminal, refusedOf, sameThread, threadView } from '@farcooler/glacier-core/select/thread'
import { Composer, NotSent } from './Composer'
import { useCompose } from '@farcooler/glacier-core/select/compose'
import { Seat } from './Seat'
import { Thread } from './Thread'

export interface OrchestratorProps {
  words: ThreadWords
  /// The workspace on show: whose orchestrator this is.
  workspace: string
  /// The pane's title, for the thread's name.
  label: string
  /// The question is open on Needs you (the page beside the pane has it).
  openOnNeeds(need: Entity<'need'>): boolean
  openWhere?(need: Entity<'need'>): string | undefined
  /// The page beside the pane holds the window's one primary (an open card with its own answers): no question here takes it.
  pagePrimary?: boolean
  /// A question card starts or stops holding the window's one primary.
  onPrimary?(held: boolean): void
  onOpenNeeds(need: Entity<'need'>): void
  onOpenLanding(landing: Entity<'landing'>): void
  onOpenAgent(agent: Entity<'agent'>): void
  age(ms: number): string
  /// Why the runner didn't take an answer, as a sentence.
  notTaken?(refusal: Refusal): string
  /// Why Stop failed, as a sentence, from the runner's word.
  notStopped?(word: string): string
}


export function Orchestrator(props: OrchestratorProps): ReactNode {
  const { words, workspace } = props
  const { actions } = useGlacier()
  const terminal = useSelector(useCallback(state => orchestratorTerminal(state, workspace), [workspace]))
  const select = useMemo(() => threadView(terminal, workspace), [terminal, workspace])
  const view = useSelector(select, sameThread)
  // Until the Agents list is read, no orchestrator may only mean not read yet: that is opening, not first run.
  const opening = useSelector(state => state.topics[terminal === null ? `agents:${workspace}` : `thread:${terminal}`]?.status !== 'live')
  // Set while nothing runs in the orchestrator's place (ov-1896): its thread stays, and nothing can be sent.
  const seat = useSelector(useMemo(() => seatOf(workspace), [workspace]))
  const live = seat ? null : terminal
  // Another device took the orchestrator: this one only watches, with its draft kept, until it sends (ov-2034).
  const viewing = useSelector(state => live ? state.ui.viewing[live] : undefined)
  const compose = useCompose(workspace, live ? (text, pasted, files, unheard, waiting, over) => actions.say(live, text, pasted, files, unheard, waiting, over) : null, live)
  const { box, draft, send } = compose
  const boxHeld = useSelector(useMemo(() => orchestratorHeld(workspace), [workspace]))

  const reply = useCallback(() => box.current?.focus(), [box])

  // Until the runner has it: the button says so, and takes no second press.
  const [halting, setHalting] = useState(false)
  const stop = async (): Promise<void> => {
    if (!terminal) return
    const { turn } = view
    actions.draft(workspace, { notStopped: null })
    setHalting(true)
    const word = await actions.stop(terminal).finally(() => setHalting(false))
    if (word !== null) actions.draft(workspace, { notStopped: { word, turn } })
  }
  const ask = (text: string): void => {
    if (live) void send(text, [])
    else {
      actions.draft(workspace, { text, pasted: [], notSent: false })
      box.current?.focus()
    }
  }

  const attach = (files: FileList | null): void => void actions.attach(workspace, [...files ?? []])
  // Files held over any part of the pane. Moving between its parts leaves one after entering the next, so it counts.
  const over = useRef(0)
  const [dropping, setDropping] = useState(false)
  const onDrag = (event: DragEvent, by: 0 | 1 | -1): void => {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    over.current += by
    if (by) setDropping(over.current > 0)
  }
  const onDropFiles = (event: DragEvent): void => {
    over.current = 0
    setDropping(false)
    if (!event.dataTransfer.files.length) return
    event.preventDefault()
    attach(event.dataTransfer.files)
  }

  const files = draft.files ?? []
  const said = refusedOf(draft, words.refused, words.notSent)
  // Send becomes Stop while the orchestrator works and the box is empty; a message typed meanwhile still sends, and waits its turn.
  const empty = !draft.text.trim() && !files.length
  const stopping = !seat && view.working && empty
  const firstRun = view.empty && !opening && seat?.state !== 'ended'
  const notStopped = !seat && view.working && draft.notStopped?.turn === view.turn && props.notStopped?.(draft.notStopped.word)
  return (
    <div className="g-orch" data-working={view.working || undefined} data-first-run={firstRun || undefined}
      onDragEnter={event => onDrag(event, 1)} onDragOver={event => onDrag(event, 0)} onDragLeave={event => onDrag(event, -1)} onDrop={onDropFiles}>
      {firstRun ? (
        <div className="g-first">
          <p>{words.firstRun.intro}</p>
          <p>{words.firstRun.prompt}</p>
          <div className="g-first-asks">
            {words.firstRun.asks.map(text => <Button key={text} variant="ghost" icon="message-square" onClick={() => ask(text)}>{text}</Button>)}
          </div>
          {!terminal && !seat && <p className="g-first-note">{words.noOrchestrator}</p>}
        </div>
      ) : (
        <div className="g-orch-thread">
          <Thread terminal={terminal} workspace={workspace} view={select} label={words.thread} words={words} openOnNeeds={props.openOnNeeds} openWhere={props.openWhere} pagePrimary={props.pagePrimary} onPrimary={props.onPrimary} onOpenNeeds={props.onOpenNeeds}
            onOpenLanding={props.onOpenLanding} onOpenAgent={props.onOpenAgent} onReply={reply} age={props.age} notTaken={props.notTaken} />
        </div>
      )}
      {seat && !opening && <Seat seat={seat} workspace={workspace} />}
      {!seat && view.doing && <p className="g-doing" role="status">{view.doing}…</p>}
      {viewing && <p className="g-doing" data-viewer role="status">{viewing}</p>}
      <Composer compose={compose} label={words.composer} sendLabel={words.send} disabled={!live} frame files={words}
        instead={stopping ? <IconButton icon="square" label={words.stop} className="g-send" data-stop loading={halting} onClick={() => void stop()} /> : undefined} />
      {boxHeld && !said && <p className="g-doing" data-box-held role="status">{boxHeld}</p>}
      {said && <NotSent compose={compose} said={said} words={words} />}
      {notStopped && <p className="g-not-sent" role="alert">{notStopped}</p>}
      {dropping && <p className="g-drop" aria-hidden>{words.drop}</p>}
    </div>
  )
}
