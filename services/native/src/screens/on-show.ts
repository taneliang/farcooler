/// Whether the page this is drawn on is the one showing. Its tab keeps it while another shows (wiring/tabs.tsx), and a
/// system sheet of its would stay over that one, so each sheet asks. The orchestrator's pane is on no page, and shows
/// whenever it is drawn.

import { NavigationContext } from '@react-navigation/native'
import { useCallback, useContext, useSyncExternalStore } from 'react'

export function useOnShow(): boolean {
  const page = useContext(NavigationContext)
  const on = useCallback((changed: () => void) => {
    const stops = page ? [page.addListener('focus', changed), page.addListener('blur', changed)] : []
    return () => { for (const stop of stops) stop() }
  }, [page])
  const shows = (): boolean => page?.isFocused() ?? true
  return useSyncExternalStore(on, shows, shows)
}
