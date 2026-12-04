/// What this browser calls itself: on the account's device list, and on the
/// screen of whoever approves it.
///
/// Apple's phones and tablets don't say so plainly (ov-1615). An iPhone's user
/// agent says "like Mac OS X". iPadOS, and an iPhone asked for the desktop
/// site, say "Macintosh", so touch tells them from a Mac, which has none, and
/// the screen's short side tells a phone from a tablet. A Home Screen web app
/// names no browser at all. Client hints (`userAgentData`, Chromium only) are
/// believed first: a reduced user agent may not place the device.

export interface Navigating {
  userAgent: string
  userAgentData?: { platform?: string }
  maxTouchPoints?: number
  /// `navigator.standalone`: true in an iOS Home Screen web app.
  standalone?: boolean
  screen?: { width: number; height: number }
}

/// Every iPhone's short side is under this many points, every iPad's over it.
const TABLET_FROM = 600

const HINTS: Record<string, string> = { Windows: 'Windows', macOS: 'Mac', Android: 'Android', 'Chrome OS': 'ChromeOS', 'Chromium OS': 'ChromeOS', Linux: 'Linux' } // platform copy: client-hint names of operating systems

function platform(from: Navigating): string {
  const ua = from.userAgent
  const hinted = HINTS[from.userAgentData?.platform ?? '']
  if (hinted) return hinted
  if (/iPad/.test(ua)) return 'iPad'
  if (/iPhone|iPod/.test(ua)) return 'iPhone'
  if (/Macintosh/.test(ua) && (from.maxTouchPoints ?? 0) > 1) {
    const side = from.screen ? Math.min(from.screen.width, from.screen.height) : TABLET_FROM
    return side < TABLET_FROM ? 'iPhone' : 'iPad'
  }
  if (/Android/.test(ua)) return 'Android'
  return /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'Computer'
}

function browser(from: Navigating, os: string): string {
  const ua = from.userAgent
  if (/Edg\/|EdgiOS\/|EdgA\//.test(ua)) return 'Edge'
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox'
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome'
  if (/Safari\//.test(ua)) return 'Safari'
  // A Home Screen web app is Safari's, though it doesn't say so.
  return from.standalone && (os === 'iPhone' || os === 'iPad') ? 'Safari' : 'Browser'
}

export function deviceName(from: Navigating): string {
  const os = platform(from)
  return `${browser(from, os)} on ${os}` // platform copy: this browser's own name for itself (ov-1615)
}

/// This page's own.
export function thisDevice(): string {
  const { userAgent, maxTouchPoints, userAgentData, standalone } = navigator as Navigator & Navigating
  return deviceName({ userAgent, maxTouchPoints, userAgentData, standalone, screen: { width: screen.width, height: screen.height } })
}
