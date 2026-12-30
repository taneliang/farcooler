/// Keeps a field that is in a page which scrolls over the keyboard (ov-2236): a reply on Needs you, in its list or on a page
/// of its own. As the keyboard comes, and as the field grows a line at its foot, the page is scrolled by what is behind it.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ComponentRef, type ReactNode } from 'react'
import { useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import { space } from '../shared/theme'
import { useKeyboard } from './keyboard'

const Scrolls = createContext<(by: number) => void>(() => {})

/// What a page that scrolls gives its fields: put `Provider` round them, and `onScroll` on the page. `goTo` is the page's own.
export function useReveals(goTo: (offset: number) => void): { onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void; reveals(children: ReactNode): ReactNode } {
  const offset = useRef(0), latest = useRef(goTo)
  latest.current = goTo
  return useMemo(() => {
    const by = (more: number): void => { offset.current += more; latest.current(offset.current) }
    return {
      onScroll: ({ nativeEvent: { contentOffset } }) => { offset.current = contentOffset.y },
      reveals: children => <Scrolls.Provider value={by}>{children}</Scrolls.Provider>,
    }
  }, [])
}

/// The keyboard's own move, and the page's by it. Only then is what is still behind it known.
const MOVED_MS = 350

export function Revealed({ children }: { children: ReactNode }): ReactNode {
  const field = useRef<ComponentRef<typeof View>>(null)
  const scroll = useContext(Scrolls)
  const keyboard = useKeyboard(), { height } = useWindowDimensions()
  const over = height - keyboard - space['2']
  const look = useCallback(() => {
    if (keyboard) field.current?.measureInWindow((_x, y, _width, tall) => { const behind = Math.ceil(y + tall - over); if (behind > 0) scroll(behind) })
  }, [keyboard, over, scroll])
  useEffect(() => {
    const later = setTimeout(look, MOVED_MS)
    return () => clearTimeout(later)
  }, [look])
  return <View ref={field} onLayout={look}>{children}</View>
}
