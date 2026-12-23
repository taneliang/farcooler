/// The files a thread's row draws (ov-1895): a picture inline, which opens
/// over the page, and any other file as its name, its size and Download. The
/// runner says which is which, and whether to draw a picture unasked
/// (`RowFile`). Bytes come through the sync layer, named by a row and a place
/// on it, and are shown from a `blob:` URL: nothing here builds an address from
/// anything an agent wrote.
///
/// A row is drawn only near the view (VirtualList), so a picture is asked for
/// as it comes near.

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { Button } from '../../ui'
import type { ThreadWords } from '@farcooler/glacier-core/select/thread'
import type { RowFile } from '@farcooler/glacier-core/protocol/messages'
import { useGlacier, type Picture as Held } from '@farcooler/glacier-core/select/hooks'

/// A `blob:` URL for as long as the component draws it.
export function useBlobUrl(blob: Blob | null): string | null {
  const url = useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return url
}

/// A picture opened over the page.
export interface Viewing {
  name: string
  blob: Blob
}

export interface FileProps {
  terminal: string
  file: RowFile
  words: ThreadWords['files']
  /// The tab stop of its buttons: the thread is one stop, and its active line's are the next.
  stop: 0 | -1
  /// Open a picture over the page.
  onView(viewing: Viewing): void
}

/// `alt` is what a reply's Markdown calls it, when it does.
export function Picture({ terminal, file, words, stop, onView, alt }: FileProps & { alt?: string }): ReactNode {
  const { files } = useGlacier().sync
  const name = alt || file.name
  const [held, setHeld] = useState<Held | null>(() => files.held(terminal, file))
  /// Asked for: at once, or by the button a large one waits behind.
  const [asked, setAsked] = useState(file.auto)
  const [failed, setFailed] = useState(false)
  const url = useBlobUrl(held?.blob ?? null)
  const key = `${file.from}|${file.row}|${file.index}`
  useEffect(() => {
    if (held || !asked || failed) return
    const gone = new AbortController()
    files.picture(terminal, file, gone.signal).then(
      picture => { if (!gone.signal.aborted) setHeld(picture) },
      () => { if (!gone.signal.aborted) setFailed(true) },
    )
    return () => gone.abort()
    // `file` is a new object each time its row changes; what it names is `key`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [files, terminal, key, held, asked, failed])

  if (held && url) {
    const { size } = held
    return (
      <span className="g-picture" data-state="shown">
        <button type="button" className="g-picture-open" tabIndex={stop} aria-label={words.open.replace('{name}', name)} onClick={() => onView({ name, blob: held.blob })}>
          {/* Its own size, once known, holds its place before it is decoded, so a row scrolled back to doesn't jump. */}
          <img src={url} alt={name} decoding="async" width={size?.width} height={size?.height}
            onLoad={event => { held.size = { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight } }}
            onError={() => {
              // Bytes that aren't the picture their name says.
              files.forget(terminal, file)
              setHeld(null)
              setFailed(true)
            }} />
        </button>
      </span>
    )
  }
  return (
    <span className="g-picture" data-state={failed ? 'failed' : asked ? 'loading' : 'asking'}>
      <span className="g-file-name">{name}</span>
      {failed ? <>
        <span className="g-file-said">{words.failed}</span>
        <Button tabIndex={stop} onClick={() => { setFailed(false); setAsked(true) }}>{words.retry}</Button>
      </> : asked ? <span className="g-file-said">{words.loading}</span>
        : <Button tabIndex={stop} onClick={() => setAsked(true)}>{words.load.replace('{size}', file.size)}</Button>}
    </span>
  )
}

export function FileRow({ terminal, file, words, stop }: FileProps): ReactNode {
  const { files } = useGlacier().sync
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saved, setSaved] = useState<Blob | null>(null)
  const url = useBlobUrl(saved)
  const link = useRef<HTMLAnchorElement>(null)
  // The browser saves what a link with `download` names when it is pressed, and the bytes have only now come.
  useEffect(() => { if (url) link.current?.click() }, [url])
  const save = async (): Promise<void> => {
    setSaving(true)
    setFailed(false)
    try {
      setSaved(await files.download(terminal, file))
    } catch {
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="g-file">
      <span className="g-file-about">
        <span className="g-file-name">{file.name}</span>
        <span className="g-file-said">{file.fetchable ? file.size : `${file.size} · ${words.tooLarge}`}</span>
        {failed && <span className="g-file-said" role="alert">{words.failed}</span>}
      </span>
      {file.fetchable && <Button tabIndex={stop} loading={saving} onClick={() => void save()}>{words.download}</Button>}
      {url && <a ref={link} href={url} download={file.name} hidden />}
    </div>
  )
}

/// Each of a row's files, under its words.
export function RowFiles({ files, ...props }: Omit<FileProps, 'file'> & { files: readonly RowFile[] }): ReactNode {
  return <div className="g-files">{files.map(file => file.image
    ? <Picture key={`${file.row}|${file.index}`} {...props} file={file} />
    : <FileRow key={`${file.row}|${file.index}`} {...props} file={file} />)}</div>
}
