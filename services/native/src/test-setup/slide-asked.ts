/// Whether a link asks for the slide's check (SlideCheck.tsx), and with the orchestrator writing. Null for any other
/// link and for none. It read every other link as asking, so each test build said '{"n":0}' at the window's top left
/// (ov-2288).
export function slideAsked(url: string | null | undefined): 'rest' | 'writing' | null {
  const found = /\/slide(-writing)?(?:[?#]|$)/.exec(url ?? '')
  return found ? found[1] ? 'writing' : 'rest' : null
}
