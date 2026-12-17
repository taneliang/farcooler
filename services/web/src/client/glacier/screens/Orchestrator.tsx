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

import { useCallback, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'

import { Button, IconButton } from '../../ui'
import { isPaste, Pasted, type Selection } from '../components/composer/pasted'
import type { ThreadWords } from '../components/composer/words'
import type { Entity } from '../protocol/messages'
import type { Attachment } from '../protocol/transport'
import type { Refusal } from '../store/store'
import { useGlacier, useSelector } from '../select/hooks'
import { seatOf } from '../select/agents'
import { draftOf, orchestratorTerminal, sameThread, threadView } from '../select/thread'
import { useBlobUrl } from './Files'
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
  const { actions, store } = useGlacier()
  const terminal = useSelector(useCallback(state => orchestratorTerminal(state, workspace), [workspace]))
  const select = useMemo(() => threadView(terminal, workspace), [terminal, workspace])
  const view = useSelector(select, sameThread)
  // Until the Agents list is read, no orchestrator may only mean not read yet: that is opening, not first run.
  const opening = useSelector(state => state.topics[terminal === null ? `agents:${workspace}` : `thread:${terminal}`]?.status !== 'live')
  // Set while nothing runs in the orchestrator's place (ov-1896): its thread stays, and nothing can be sent.
  const seat = useSelector(useMemo(() => seatOf(workspace), [workspace]))
  const live = seat ? null : terminal
  const box = useRef<HTMLTextAreaElement>(null)
  const selectDraft = useMemo(() => draftOf(workspace), [workspace])
  const draft = useSelector(selectDraft)
  const before = useRef<Selection | undefined>(undefined)
  const held = () => selectDraft(store.read())

  const reply = useCallback(() => box.current?.focus(), [])

  const send = async (text: string, pasted: readonly string[], files: readonly Attachment[] = []): Promise<void> => {
    if (!live || held().sending || (!text.trim() && !files.length)) return
    actions.draft(workspace, { sending: true, notSent: false, notAttached: null })
    // The words go as typed (ov-1739): nothing trimmed or rewrapped, and what was pasted said so.
    const why = await actions.say(live, text, pasted, files)
    // The pane may be folded or on another workspace by now: what follows is the store's, not this box's.
    const { text: now, files: waiting } = held()
    if (why !== null) return actions.draft(workspace, { sending: false, notSent: true, why, ...(now ? {} : { text }) })
    // Words typed and files attached while it was going wait for the next message.
    actions.draft(workspace, { sending: false, files: waiting?.filter(file => !files.includes(file)), ...(now === text ? { text: '', pasted: [] } : {}) })
  }
  const submit = (event?: FormEvent): void => {
    event?.preventDefault()
    const now = held()
    void send(now.text, new Pasted(now.text, now.pasted).standing(), now.files)
  }
  const stop = async (): Promise<void> => {
    if (!terminal) return
    const { turn } = view
    actions.draft(workspace, { notStopped: null })
    const word = await actions.stop(terminal)
    if (word !== null) actions.draft(workspace, { notStopped: { word, turn } })
  }
  const ask = (text: string): void => {
    if (live) void send(text, [])
    else {
      actions.draft(workspace, { text, pasted: [], notSent: false })
      box.current?.focus()
    }
  }

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const input = event.nativeEvent as InputEvent
    const now = held()
    const pasted = new Pasted(now.text, now.pasted)
    pasted.edited(event.target.value, before.current, isPaste(input.inputType ?? ''))
    before.current = undefined
    actions.draft(workspace, { text: event.target.value, pasted: pasted.held, notSent: false })
  }
  const remember = (): void => {
    const node = box.current
    if (node) before.current = { start: node.selectionStart, end: node.selectionEnd }
  }
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    remember()
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      submit()
    }
  }

  const attach = (files: FileList | null): void => void actions.attach(workspace, [...files ?? []])
  const onPaste = (event: ClipboardEvent): void => {
    remember()
    const files = event.clipboardData?.files
    if (!files?.length) return
    event.preventDefault()
    attach(files)
  }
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
  // The core words a slash command that can't carry files apart from too many of them, under the same refusal.
  const why = draft.why ?? ''
  const said = draft.notSent ? (draft.text.trimStart().startsWith('/') && words.refused[`${why}:command`] || words.refused[why]) ?? words.notSent : draft.notAttached && (words.refused[draft.notAttached] ?? words.notSent)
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
          <Thread terminal={terminal} workspace={workspace} view={select} label={words.thread} words={words} openOnNeeds={props.openOnNeeds} pagePrimary={props.pagePrimary} onPrimary={props.onPrimary} onOpenNeeds={props.onOpenNeeds}
            onOpenLanding={props.onOpenLanding} onOpenAgent={props.onOpenAgent} onReply={reply} age={props.age} notTaken={props.notTaken} />
        </div>
      )}
      {seat && !opening && <Seat seat={seat} workspace={workspace} />}
      {!seat && view.doing && <p className="g-doing" role="status">{view.doing}…</p>}
      <form className="g-composer" onSubmit={submit} aria-label={words.composer}>
        {files.length > 0 && <ul className="g-attached" aria-label={words.attached}>
          {files.map(file => <Waiting key={file.id} file={file} remove={words.remove.replace('{name}', file.name)} onRemove={() => actions.detach(workspace, file.id)} />)}
        </ul>}
        <textarea ref={box} data-composer rows={1} value={draft.text} placeholder={words.composer} aria-label={words.composer}
          enterKeyHint="send" onChange={onChange} onKeyDown={onKey} onSelect={remember} onPaste={onPaste} onDrop={remember} />
        <Attach label={words.attach} onFiles={attach} />
        {stopping
          ? <IconButton icon="square" label={words.stop} className="g-send" data-stop onClick={() => void stop()} />
          : <IconButton icon="arrow-up" label={words.send} className="g-send" type="submit" loading={draft.sending}
            disabled={!live || empty} />}
      </form>
      {said && <p className="g-not-sent" role="alert">{said}</p>}
      {notStopped && <p className="g-not-sent" role="alert">{notStopped}</p>}
      {dropping && <p className="g-drop" aria-hidden>{words.drop}</p>}
    </div>
  )
}

/// The paperclip, and the browser's own chooser behind it.
function Attach({ label, onFiles }: { label: string; onFiles(files: FileList | null): void }): ReactNode {
  const chooser = useRef<HTMLInputElement>(null)
  return <>
    <IconButton icon="paperclip" label={label} className="g-attach" onClick={() => chooser.current?.click()} />
    <input ref={chooser} type="file" multiple hidden aria-hidden tabIndex={-1} onChange={event => {
      onFiles(event.target.files)
      // So the same file can be chosen again after it was taken out.
      event.target.value = ''
    }} />
  </>
}

/// A file waiting to go: its picture, or its name, and a button to take it out.
function Waiting({ file, remove, onRemove }: { file: Attachment; remove: string; onRemove(): void }): ReactNode {
  const blob = useMemo(() => file.image ? new Blob([file.data as BlobPart], { type: file.mime }) : null, [file])
  const url = useBlobUrl(blob)
  return (
    <li className="g-waiting" data-image={file.image || undefined} title={file.name}>
      {url ? <img src={url} alt={file.name} /> : <span className="g-waiting-name">{file.name}</span>}
      <IconButton icon="x" label={remove} onClick={onRemove} />
    </li>
  )
}
