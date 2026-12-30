/// The box a message is written in and its Send: the orchestrator pane's
/// (ov-1743) and a ticket's one-line one (ov-1757). Its state is
/// glacier-core's (select/compose.ts). The pane's also takes files (ov-1895):
/// given `files`, it draws what waits and the paperclip.

import { useLayoutEffect, useMemo, useRef, type ChangeEvent, type ClipboardEvent, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'

import { Button, IconButton } from '../../ui'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { Attachment } from '@farcooler/glacier-core/protocol/transport'
import type { Compose } from '@farcooler/glacier-core/select/compose'
import type { Draft } from '@farcooler/glacier-core/store/store'
import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import { isPaste, Pasted, type Selection } from '@farcooler/glacier-core/select/pasted'
import { draftOf, overAsks } from '@farcooler/glacier-core/select/thread'
import { useBlobUrl } from './Files'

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
  // It grows with its words by CSS (`field-sizing`), and by its own height in a browser without it.
  useLayoutEffect(() => {
    const node = box.current
    if (!node || CSS.supports('field-sizing', 'content')) return
    const fit = (): void => {
      node.style.height = 'auto'
      node.style.height = `${node.scrollHeight}px`
    }
    fit()
    // Its words wrap again as the pane's width changes. Its own height isn't asked about.
    let width = node.clientWidth
    const watch = new ResizeObserver(() => {
      if (node.clientWidth === width) return
      width = node.clientWidth
      fit()
    })
    watch.observe(node)
    return () => watch.disconnect()
  }, [box, draft.text])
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
      {draft.waiting && draft.sending && <Held message={draft.waiting} text={draft.text} files={waiting} />}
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

/// A message that waits for the connection (ov-2239). The line says it of the box's words while the box holds just
/// them; once it holds other words or files, or none of them (a first-run ask), the message is shown with the line.
function Held({ message, text, files }: { message: NonNullable<Draft['waiting']>; text: string; files: readonly Attachment[] }): ReactNode {
  const held = message.text === text && message.files.length === files.length && message.files.every((file, i) => file.id === files[i].id)
  return (
    <div className="g-composer-waiting" role="status">
      {!held && <p className="g-composer-held">{[...message.files.map(file => file.name), message.text].filter(Boolean).join('\n')}</p>}
      <p>Waiting for the connection. It will send by itself.</p>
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

/// Why the last send didn't go, with Retry while its words are still in the box (ov-1908). A draft left in the agent's
/// own box gives two ways past it instead, and asks once, showing it (ov-2235). Its answer isn't filled: a question card in
/// the thread above may hold the window's one primary.
export function NotSent({ compose, said, words }: { compose: Compose; said: string; words: Pick<ThreadWords, 'retry' | 'over'> }): ReactNode {
  const { draft, over, submit } = compose
  if (over && draft.over) {
    const { ask, yes } = overAsks(draft.over, words.over)
    return (
      <div className="g-not-sent" data-over role="alertdialog" aria-label={ask}>
        <span>{ask}</span>
        {draft.over.words !== null && <blockquote aria-label={words.over.held} tabIndex={0}>{draft.over.words}</blockquote>}
        <div className="g-not-sent-ways">
          <Button loading={draft.sending} onClick={over.go}>{yes}</Button>
          <Button variant="ghost" disabled={draft.sending} onClick={over.cancel}>{words.over.cancel}</Button>
        </div>
      </div>
    )
  }
  return (
    <div className="g-not-sent" role="alert">
      <span>{said}</span>
      {over ? <div className="g-not-sent-ways">{over.ways.map(how => (
        <Button key={how} loading={draft.looking === how} disabled={!!draft.looking || draft.sending} onClick={() => over.pick(how)}>{words.over[how]}</Button>
      ))}</div> : draft.notSent && <Button icon="rotate-ccw" loading={draft.sending} onClick={submit}>{words.retry}</Button>}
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
