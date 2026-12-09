/// The Electron window (ov-1751 §4; ov-1740 §5). The page is the same one a
/// browser gets; the desktop app adds three things, all of them declared
/// here so the shell and the wrapper can't disagree:
///
/// - the title region: the sidebar's top strip and every page head are
///   draggable (`-webkit-app-region: drag`, glacier.css), and what is
///   clickable inside them is not;
/// - the macOS traffic lights, which are native and sit where the wrapper
///   puts them (`setWindowButtonPosition`). The shell says where they belong
///   each time the sidebar's width changes: in the full sidebar's top strip,
///   and in the 72 px rail centred, x = 10, because they are 52 px wide;
/// - no reload on navigation (navigator.ts), so a window never flashes.
///
/// The wrapper exposes `window.farcoolerDesktop` from its preload script;
/// none exists in a browser, and then nothing here does anything.

/// The three lights, side by side: 3 × 12 px and two 8 px gaps.
export const TRAFFIC_W = 52
/// Where the lights sit, from the window's top left, with the sidebar full
/// and with it folded to its rail (--sidebar-rail-w: 72px).
export const TRAFFIC_FULL = Object.freeze({ x: 16, y: 18 })
export const TRAFFIC_RAIL = Object.freeze({ x: (72 - TRAFFIC_W) / 2, y: 18 })

export interface DesktopBridge {
  platform: 'mac' | 'windows' | 'linux'
  /// Electron's `BrowserWindow.setWindowButtonPosition`, macOS only.
  setTrafficLights?(position: { x: number; y: number }): void
}

/// The desktop wrapper's bridge, when this page is inside it.
export function desktopOf(win: object): DesktopBridge | null {
  return (win as { farcoolerDesktop?: DesktopBridge }).farcoolerDesktop ?? null
}

/// Where the lights go for a sidebar of this mode.
export function trafficPosition(mode: 'full' | 'rail' | 'none'): { x: number; y: number } {
  return mode === 'full' ? TRAFFIC_FULL : TRAFFIC_RAIL
}
