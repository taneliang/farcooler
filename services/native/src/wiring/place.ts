/// Where the app is: the page on show, and whether the orchestrator is open over it.

import { useNavigationContainerRef } from '@react-navigation/native'
import { useCallback, useEffect, useState } from 'react'
import { BackHandler } from 'react-native'

import { useOrchestratorLink } from './linking'
import type { Screens } from './stack'

/// `dock` is the pane's width beside the page, null where it is full screen; `launch` is useOrchestratorLink's.
export function usePlace(dock: number | null, launch: boolean) {
  const nav = useNavigationContainerRef<Screens>()
  const [page, setPage] = useState<string | undefined>(undefined)
  // Kept while the window is wide, so a phone turned and turned back is where it was; going to a page ends it.
  const [open, setOpen] = useOrchestratorLink(launch)
  const whole = dock === null && open
  const moved = useCallback(() => { setPage(nav.getCurrentRoute()?.name); setOpen(false) }, [nav, setOpen])
  // Android's Back leaves the orchestrator for the page under it.
  useEffect(() => {
    if (!whole) return
    const back = BackHandler.addEventListener('hardwareBackPress', () => { setOpen(false); return true })
    return () => back.remove()
  }, [whole, setOpen])
  const go = (id: string): void => {
    setOpen(id === 'orchestrator')
    if (id !== 'orchestrator' && nav.isReady() && nav.getCurrentRoute()?.name !== id) nav.resetRoot({ index: 0, routes: [{ name: id as 'Needs' | 'Board' | 'Landings' | 'Home' }] })
  }
  return { nav, page, setPage, open, setOpen, whole, moved, go }
}
