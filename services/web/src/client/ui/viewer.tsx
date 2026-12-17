/// A picture over the page (ov-1895): fitted to the window, and at its own
/// size, to scroll around, on a click of it or of the button. Escape, the
/// scrim and Close put it away, and focus goes back to what opened it.

import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useState } from 'react'

import { Button, IconButton } from './button'

export function Viewer({ name, src, words, onClose }: {
  name: string
  src: string
  words: { actual: string; fit: string; close: string }
  onClose: () => void
}) {
  const [full, setFull] = useState(false)
  const toggle = () => setFull(on => !on)
  return <BaseDialog.Root open onOpenChange={next => { if (!next) onClose() }}>
    <BaseDialog.Portal>
      <BaseDialog.Backdrop className="ui-scrim" />
      <BaseDialog.Popup className="ui-viewer" data-full={full || undefined}>
        <header className="ui-viewer-head">
          <BaseDialog.Title className="ui-viewer-name">{name}</BaseDialog.Title>
          <Button variant="ghost" onClick={toggle}>{full ? words.fit : words.actual}</Button>
          <BaseDialog.Close render={<IconButton icon="x" label={words.close} />} />
        </header>
        <div className="ui-viewer-stage" tabIndex={0}><img src={src} alt={name} onClick={toggle} /></div>
      </BaseDialog.Popup>
    </BaseDialog.Portal>
  </BaseDialog.Root>
}
