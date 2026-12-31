/// The rows' and the message boxes' Mac parts (ov-2263), over shared/hand.tsx and ios/MacHand.swift.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native'

import type { Look, Thing } from '@farcooler/glacier-core/select/navigation'
import { useGlacier } from '@farcooler/glacier-core/select/hooks'
import { MacHand, type HandEntry, type HandFile } from '../../modules/fc-device/mac-hand'
import { picked } from '../screens/pick'
import type { HandProps } from '../shared/hand'

/// Where a menu's entries lead: the app's own way there.
export const Doors = createContext<((thing: Thing, look?: Look) => void) | null>(null)

const PAGES = [['terminal', 'Terminal'], ['changes', 'Changes'], ['brief', 'Brief']] as const

/// A row's menu: what its page offers to open, and its words to copy.
export function RowHand({ what, open }: HandProps): ReactNode {
  const show = useContext(Doors)
  if (!MacHand || !show) return null
  const { ticket, agent, key, title, opens = 'Open' } = what
  const entries: HandEntry[] = [
    ...(open && opens ? [{ id: 'open', label: opens }] : []),
    ...(ticket ? PAGES.map(([id, label]) => ({ id, label: `Open ${label}` })) : []),
    ...(key ? [{ label: 'Copy Key', copy: key }] : []),
    ...(title ? [{ label: 'Copy Title', copy: title }] : []),
  ]
  const pick = (id: string): void => {
    if (id === 'open') open?.()
    else if (ticket) show({ kind: 'ticket', id: ticket }, { part: id as Look['part'], agent })
  }
  return <MacHand style={StyleSheet.absoluteFill} hover menu={entries} onPick={({ nativeEvent }) => pick(nativeEvent.id)} />
}

type Take = (files: HandFile[], unreadable: number) => Promise<void>
/// The chat a message box is in, which hands the box what is dropped on it. Returns what leaves it again.
const Chat = createContext<((take: Take) => () => void) | null>(null)

/// A chat's whole page: a file dropped anywhere on it waits beside its message box, while that takes files (ov-2311).
/// Nothing but its children elsewhere.
export function FilesOver({ style, children }: { style?: StyleProp<ViewStyle>; children: ReactNode }): ReactNode {
  const [box, setBox] = useState<{ take: Take } | null>(null)
  const join = useCallback((take: Take) => {
    const joined = { take }
    setBox(joined)
    return () => setBox(was => was === joined ? null : was)
  }, [])
  if (!MacHand) return children
  return (
    <Chat.Provider value={join}>
      <MacHand style={style} drop={box !== null} onFiles={({ nativeEvent }) => void box?.take(nativeEvent.files, nativeEvent.unreadable)}>{children}</MacHand>
    </Chat.Provider>
  )
}

/// A box that takes files dropped on it or pasted into it, for the draft under `draftKey`. A view as any other elsewhere.
export function FilesIn({ draftKey, on, style, children }: { draftKey: string; on: boolean; style?: StyleProp<ViewStyle>; children: ReactNode }): ReactNode {
  const { actions } = useGlacier()
  const join = useContext(Chat)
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
  useEffect(() => on ? join?.((files, unreadable) => newest.current(files, unreadable)) : undefined, [join, on])
  if (!MacHand) return <View style={style}>{children}</View>
  return <MacHand style={style} drop={on} box onFiles={({ nativeEvent }) => void take(nativeEvent.files, nativeEvent.unreadable)}>{children}</MacHand>
}
