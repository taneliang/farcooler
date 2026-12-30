/// The keyboard in the app's web export, which only the screenshot scripts draw (scripts/duo-shots.mjs): as tall as what they
/// put in `localStorage['fc.keyboard']`, read again on each resize. A browser says nothing of one.

import { useEffect, useState } from 'react'

const read = (): number => typeof localStorage === 'undefined' ? 0 : Number(localStorage.getItem('fc.keyboard') ?? 0)

export function useKeyboard(): number {
  const [height, setHeight] = useState(read)
  useEffect(() => {
    const now = (): void => setHeight(read())
    window.addEventListener('resize', now)
    return () => window.removeEventListener('resize', now)
  }, [])
  return height
}
