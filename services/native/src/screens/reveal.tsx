/// Keeps a field that is in a page which scrolls over the keyboard (ov-2236): a reply on Needs you, in its list or on a page
/// of its own. As the keyboard comes, and as the field grows a line at its foot, the page is scrolled by what is behind it.
///
/// On an iPhone UIKit does the first, in the keyboard's own move (KeyboardReveal, ov-2314). What is left here then finds
/// nothing behind, but where the page was made shorter for the keyboard after that.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ComponentRef, type ReactNode, type RefObject } from 'react'
import { useWindowDimensions, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native'

import { KeyboardReveal } from '../../modules/fc-device/keyboard-reveal'
import { space } from '../shared/theme'
import { FADE } from './faded'
import { PageRoom } from './follows'
import { useKeyboard } from './keyboard'

interface Scrolling { by(more: number): void; page?: RefObject<ComponentRef<typeof View> | null> }
const Scrolls = createContext<Scrolling>({ by: () => {} })

/// What a page that scrolls gives its fields: put `Provider` round them, and `onScroll` on the page. `goTo` is the page's own.
/// `page` is what it scrolls in, where something else is between that and the keyboard (a ticket's top).
export function useReveals(goTo: (offset: number) => void, page?: Scrolling['page']): { onScroll(event: NativeSyntheticEvent<NativeScrollEvent>): void; reveals(children: ReactNode): ReactNode } {
  const offset = useRef(0), latest = useRef(goTo)
  latest.current = goTo
  return useMemo(() => {
    const scrolling: Scrolling = { by: more => { offset.current += more; latest.current(offset.current) }, page }
    return {
      onScroll: ({ nativeEvent: { contentOffset } }) => { offset.current = contentOffset.y },
      reveals: children => <Scrolls.Provider value={scrolling}>{children}</Scrolls.Provider>,
    }
  }, [page])
}

/// The keyboard's own move, and the page's by it. Only then is what is still behind it known.
const MOVED_MS = 350

export function Revealed({ children }: { children: ReactNode }): ReactNode {
  const field = useRef<ComponentRef<typeof View>>(null)
  const { by, page } = useContext(Scrolls)
  // Its page may be made shorter for the keyboard only after that has come.
  const room = useContext(PageRoom)
  const keyboard = useKeyboard(), { height } = useWindowDimensions()
  const over = height - keyboard - space['2']
  const look = useCallback(() => {
    const to = (foot: number): void => field.current?.measureInWindow((_x, y, _width, tall) => { const behind = Math.ceil(y + tall - foot); if (behind > 0) by(behind) })
    if (!keyboard) return
    if (page?.current) page.current.measureInWindow((_x, y, _width, tall) => to(Math.min(over, y + tall - FADE)))
    else to(over)
  }, [keyboard, over, by, page])
  useEffect(() => {
    const later = setTimeout(look, MOVED_MS)
    return () => clearTimeout(later)
  }, [look, room])
  const box = <View ref={field} onLayout={look}>{children}</View>
  return KeyboardReveal ? <KeyboardReveal gap={space['2']} fade={page ? FADE : 0}>{box}</KeyboardReveal> : box
}
