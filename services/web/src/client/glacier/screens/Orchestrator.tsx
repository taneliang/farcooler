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

import { useCallback, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'

import { Button, IconButton } from '../../ui'
import { isPaste, Pasted, type Selection } from '../components/composer/pasted'
import type { ThreadWords } from '../components/composer/words'
import type { Entity } from '../protocol/messages'
import { useGlacier, useSelector } from '../select/hooks'
import { orchestratorTerminal, sameThread, threadView } from '../select/thread'
import { Thread } from './Thread'

export interface OrchestratorProps {
  words: ThreadWords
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
}

export function Orchestrator(props: OrchestratorProps): ReactNode {
  const { words } = props
  const { actions } = useGlacier()
  const terminal = useSelector(orchestratorTerminal)
  const select = useMemo(() => threadView(terminal), [terminal])
  const view = useSelector(select, sameThread)
  const opening = useSelector(state => terminal !== null && state.topics[`thread:${terminal}`]?.status !== 'live')
  const box = useRef<HTMLTextAreaElement>(null)
  const [draft, setDraft] = useState('')
  const pasted = useRef(new Pasted())
  const before = useRef<Selection | undefined>(undefined)
  const [sending, setSending] = useState(false)
  const [notSent, setNotSent] = useState(false)

  const reply = useCallback(() => box.current?.focus(), [])
  const put = (text: string): void => {
    setDraft(text)
    pasted.current = new Pasted(text)
    setNotSent(false)
  }

  const send = async (text: string, pastes: readonly string[]): Promise<void> => {
    if (!terminal || sending || !text.trim()) return
    setSending(true)
    setNotSent(false)
    // The words go as typed (ov-1739): nothing trimmed or rewrapped, and what was pasted said so.
    const ok = await actions.say(terminal, text, pastes)
    setSending(false)
    if (!ok) return setNotSent(true)
    if (box.current?.value === text) put('')
  }
  const submit = (event?: FormEvent): void => {
    event?.preventDefault()
    void send(draft, pasted.current.standing())
  }
  const stop = (): void => {
    if (terminal) void actions.stop(terminal)
  }
  const ask = (text: string): void => {
    if (terminal) void send(text, [])
    else {
      put(text)
      box.current?.focus()
    }
  }

  const onChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const input = event.nativeEvent as InputEvent
    pasted.current.edited(event.target.value, before.current, isPaste(input.inputType ?? ''))
    before.current = undefined
    setDraft(event.target.value)
    setNotSent(false)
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

  // Send becomes Stop while the orchestrator works and the box is empty; a message typed meanwhile still sends, and waits its turn.
  const stopping = view.working && !draft.trim()
  const firstRun = view.empty && !opening
  return (
    <div className="g-orch" data-working={view.working || undefined} data-first-run={firstRun || undefined}>
      {firstRun ? (
        <div className="g-first">
          <p>{words.firstRun.intro}</p>
          <p>{words.firstRun.prompt}</p>
          <div className="g-first-asks">
            {words.firstRun.asks.map(text => <Button key={text} variant="ghost" icon="message-square" onClick={() => ask(text)}>{text}</Button>)}
          </div>
          {!terminal && <p className="g-first-note">{words.noOrchestrator}</p>}
        </div>
      ) : (
        <div className="g-orch-thread">
          <Thread terminal={terminal} label={words.thread} words={words} openOnNeeds={props.openOnNeeds} pagePrimary={props.pagePrimary} onPrimary={props.onPrimary} onOpenNeeds={props.onOpenNeeds}
            onOpenLanding={props.onOpenLanding} onOpenAgent={props.onOpenAgent} onReply={reply} age={props.age} />
        </div>
      )}
      {view.doing && <p className="g-doing" role="status">{view.doing}…</p>}
      <form className="g-composer" onSubmit={submit} aria-label={words.composer}>
        <textarea ref={box} data-composer rows={1} value={draft} placeholder={words.composer} aria-label={words.composer}
          enterKeyHint="send" onChange={onChange} onKeyDown={onKey} onSelect={remember} onPaste={remember} onDrop={remember} />
        {stopping
          ? <IconButton icon="square" label={words.stop} className="g-send" data-stop onClick={stop} />
          : <IconButton icon="arrow-up" label={words.send} className="g-send" type="submit" loading={sending}
            disabled={!terminal || !draft.trim()} />}
      </form>
      {notSent && <p className="g-not-sent" role="alert">{words.notSent}</p>}
    </div>
  )
}
