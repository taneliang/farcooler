/// The picture viewer (ov-1895): fitted to the window, or at its own size to scroll around.

import { useEffect, useState } from 'react'

import { Viewer } from '../../src/client/ui/viewer'
import { LONG, NONE, type Meta, type Story } from './story'

export default { title: 'UI/Viewer' } satisfies Meta

const WORDS = { actual: 'Actual size', fit: 'Fit to window', close: 'Close' }

/// A picture drawn here, as a blob: the policy takes images from blob: and the app's own files.
function Picture({ width, height, name = 'screenshot.png', full = false }: { width: number; height: number; name?: string; full?: boolean }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    const canvas = new OffscreenCanvas(width, height)
    const g = canvas.getContext('2d')!
    for (let x = 0; x < width; x += 40) for (let y = 0; y < height; y += 40) {
      g.fillStyle = (x + y) % 80 ? '#5b7fa6' : '#d8e1ea'
      g.fillRect(x, y, 40, 40)
    }
    void canvas.convertToBlob().then(blob => setSrc(URL.createObjectURL(blob)))
  }, [width, height])
  useEffect(() => {
    if (full && src) (document.querySelector('.ui-viewer-head .ui-button') as HTMLElement | null)?.click()
  }, [full, src])
  // Until the picture is made, the check waits (stories-check.mjs).
  return src ? <Viewer name={name} src={src} words={WORDS} onClose={NONE} /> : <span data-story-wait />
}

export const Fitted: Story = { window: true, render: () => <Picture width={1600} height={1000} /> }
export const ActualSize: Story = { window: true, render: () => <Picture width={1600} height={1000} full /> }
export const Small: Story = { window: true, render: () => <Picture width={120} height={80} /> }
export const LongText: Story = { window: true, render: () => <Picture width={800} height={600} name={LONG} /> }
