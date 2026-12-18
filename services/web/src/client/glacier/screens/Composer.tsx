/// The box a message is written in and its Send: the orchestrator pane's
/// (ov-1743) and a ticket's one-line one (ov-1757). What is typed is the
/// store's, under `draftKey`, not the component's, so folding the pane or
/// leaving the ticket loses none of it, and a refused send keeps it. The
/// pane's also takes files (ov-1895): given `files`, it draws what waits and
/// the paperclip.

import { useMemo, useRef, type ChangeEvent, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'

import { Button, IconButton } from '../../ui'
import { isPaste, Pasted, type Selection } from '../components/composer/pasted'
import type { ThreadWords } from '../components/composer/words'
import type { Attachment } from '@farcooler/glacier-core/protocol/transport'
import type { Draft } from '@farcooler/glacier-core/store/store'
import { useGlacier, useSelector } from '@farcooler/glacier-core/select/hooks'
import { draftOf } from '@farcooler/glacier-core/select/thread'
import { useBlobUrl } from './Files'

export interface Compose {
  draftKey: string
  draft: Draft
  box: RefObject<HTMLTextAreaElement | null>
  /// Send `text` now, with `files`; `pasted` is what of it was pasted.
  send(text: string, pasted: readonly string[], files?: readonly Attachment[]): Promise<void>
  /// Send what the box holds now: the form's Send, and a refused send's Retry.
  submit(): void
}

/// The composer's state under `draftKey`. `deliver` sends, and answers null
/// once the runner took it, else the word it was refused with; it is null
/// while there is nobody to send to.
export function useCompose(draftKey: string, deliver: ((text: string, pasted: readonly string[], files: readonly Attachment[]) => Promise<string | null>) | null): Compose {
  const { actions, store } = useGlacier()
  const box = useRef<HTMLTextAreaElement>(null)
  const select = useMemo(() => draftOf(draftKey), [draftKey])
  const draft = useSelector(select)
  const held = () => select(store.read())
  const send = async (text: string, pasted: readonly string[], files: readonly Attachment[] = []): Promise<void> => {
    if (!deliver || held().sending || (!text.trim() && !files.length)) return
    actions.draft(draftKey, { sending: true, notSent: false, notAttached: null })
    // The words go as typed (ov-1739): nothing trimmed or rewrapped, and what was pasted said so.
    const why = await deliver(text, pasted, files)
    // The page may have moved on by now: what follows is the store's, not this box's.
    const { text: now, files: waiting } = held()
    if (why !== null) return actions.draft(draftKey, { sending: false, notSent: true, why, ...(now ? {} : { text }) })
    // Words typed and files attached while it was going wait for the next message.
    actions.draft(draftKey, { sending: false, files: waiting?.filter(file => !files.includes(file)), ...(now === text ? { text: '', pasted: [] } : {}) })
  }
  const submit = (): void => {
    const now = held()
    void send(now.text, new Pasted(now.text, now.pasted).standing(), now.files)
  }
  return { draftKey, draft, box, send, submit }
}

export function Composer(props: {
  compose: Compose
  /// What the box is for: its placeholder and its name.
  label: string
  sendLabel: string
  disabled?: boolean
  className?: string
  /// Drawn in Send's place (Stop, while the orchestrator works).
  instead?: ReactNode
  /// The frame's ⌘J goes to the pane's box alone.
  frame?: boolean
  /// Files can go with the message: what the paperclip and each waiting file say.
  files?: ThreadWords
}): ReactNode {
  const { compose: { draftKey, draft, box, submit } } = props
  const { actions, store } = useGlacier()
  const before = useRef<Selection | undefined>(undefined)
  const held = () => draftOf(draftKey)(store.read())
  const onSubmit = (event: FormEvent): void => {
    event.preventDefault()
    submit()
  }
  const onChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const input = event.nativeEvent as InputEvent
    const now = held()
    const pasted = new Pasted(now.text, now.pasted)
    pasted.edited(event.target.value, before.current, isPaste(input.inputType ?? ''))
    before.current = undefined
    actions.draft(draftKey, { text: event.target.value, pasted: pasted.held, notSent: false })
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
  const { files: words } = props
  const attach = (files: FileList | null): void => void actions.attach(draftKey, [...files ?? []])
  const onPaste = (event: ClipboardEvent): void => {
    remember()
    const files = event.clipboardData?.files
    if (!words || !files?.length) return
    event.preventDefault()
    attach(files)
  }
  const waiting = draft.files ?? []
  return (
    <form className={props.className ? `g-composer ${props.className}` : 'g-composer'} onSubmit={onSubmit} aria-label={props.label}>
      {words && waiting.length > 0 && <ul className="g-attached" aria-label={words.attached}>
        {waiting.map(file => <Waiting key={file.id} file={file} remove={words.remove.replace('{name}', file.name)} onRemove={() => actions.detach(draftKey, file.id)} />)}
      </ul>}
      <textarea ref={box} data-composer={props.frame || undefined} rows={1} value={draft.text} placeholder={props.label} aria-label={props.label}
        enterKeyHint="send" onChange={onChange} onKeyDown={onKey} onSelect={remember} onPaste={onPaste} onDrop={remember} />
      {words && <Attach label={words.attach} onFiles={attach} />}
      {props.instead ?? <IconButton icon="arrow-up" label={props.sendLabel} className="g-send" type="submit" loading={draft.sending}
        disabled={props.disabled || (!draft.text.trim() && !waiting.length)} />}
    </form>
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

/// Why the last send didn't go, with Retry while its words are still in the box (ov-1908).
export function NotSent({ compose, said, retry }: { compose: Compose; said: string; retry: string }): ReactNode {
  return (
    <div className="g-not-sent" role="alert">
      <span>{said}</span>
      {compose.draft.notSent && <Button variant="ghost" icon="rotate-ccw" loading={compose.draft.sending} onClick={compose.submit}>{retry}</Button>}
    </div>
  )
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
