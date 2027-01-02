/// What the system hands a message box: files pasted into it, or dropped on it (ov-2263, ov-2385). They wait beside the
/// message as a picked one does (attaching.tsx), and the box says of any that couldn't be read.

import { useRef } from 'react'

import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import type { HandFile } from '../../modules/fc-device/mac-hand'
import { picked } from './pick'

export type Take = (files: readonly HandFile[], unreadable: number) => Promise<void>

/// For the draft under `draftKey`. It is the same one always, and takes for the newest draft.
export function useTake(draftKey: string): Take {
  const { actions } = useGlacier()
  const take: Take = async (files, unreadable) => {
    const chosen = files.map(file => picked(file.uri, file.name, file.type, file.size, undefined))
    try {
      if (chosen.length) await actions.attach(draftKey, chosen)
      if (unreadable) actions.draft(draftKey, { notAttached: 'unreadable' })
    } catch {
      actions.draft(draftKey, { notAttached: 'unreadable' })
    } finally {
      for (const file of chosen) file.drop()
    }
  }
  const newest = useRef(take)
  newest.current = take
  return useRef<Take>((files, unreadable) => newest.current(files, unreadable)).current
}
