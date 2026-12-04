// What a browser calls itself (src/client/device-name.ts, ov-1615), over real
// user-agent strings and client hints. An iPhone's says "like Mac OS X", and
// iPadOS (and an iPhone asking for the desktop site) says "Macintosh".

import { describe, expect, it } from 'vitest'

import { deviceName, type Navigating } from '../src/client/device-name'

const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1'
/// A Home Screen web app: no `Version/` and no `Safari/`.
const IPHONE_HOME_SCREEN = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
const IPAD_MOBILE = 'Mozilla/5.0 (iPad; CPU OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1'
/// iPadOS's default, desktop-class user agent, which Safari on a Mac also sends.
const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const MAC_HOME_SCREEN = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'

const phone = { maxTouchPoints: 5, screen: { width: 390, height: 844 } }
const pad = { maxTouchPoints: 5, screen: { width: 820, height: 1180 } }
const mac = { maxTouchPoints: 0, screen: { width: 1512, height: 982 } }

const cases: [string, Navigating, string][] = [
  ['iPhone Safari', { userAgent: IPHONE_SAFARI, ...phone }, 'Safari on iPhone'],
  ['iPhone Home Screen app', { userAgent: IPHONE_HOME_SCREEN, standalone: true, ...phone }, 'Safari on iPhone'],
  ['iPhone asking for the desktop site', { userAgent: MAC_SAFARI, ...phone }, 'Safari on iPhone'],
  ['iPhone Home Screen app with a Mac user agent', { userAgent: MAC_HOME_SCREEN, standalone: true, ...phone }, 'Safari on iPhone'],
  ['the largest iPhone, landscape', { userAgent: MAC_SAFARI, maxTouchPoints: 5, screen: { width: 956, height: 440 } }, 'Safari on iPhone'],
  ['iPad Safari', { userAgent: MAC_SAFARI, ...pad }, 'Safari on iPad'],
  ['the smallest iPad', { userAgent: MAC_SAFARI, maxTouchPoints: 5, screen: { width: 744, height: 1133 } }, 'Safari on iPad'],
  ['iPad Home Screen app', { userAgent: MAC_HOME_SCREEN, standalone: true, ...pad }, 'Safari on iPad'],
  ['iPad asking for the mobile site', { userAgent: IPAD_MOBILE, ...pad }, 'Safari on iPad'],
  ['Chrome on iPhone', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/129.0.6668.69 Mobile/15E148 Safari/604.1', ...phone }, 'Chrome on iPhone'],
  ['Firefox on iPhone', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 14_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/130.0 Mobile/15E148 Safari/605.1.15', ...phone }, 'Firefox on iPhone'],
  ['Edge on iPhone', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 EdgiOS/129.0.2792.84 Mobile/15E148 Safari/604.1', ...phone }, 'Edge on iPhone'],
  ['Mac Safari', { userAgent: MAC_SAFARI, ...mac }, 'Safari on Mac'],
  ['a Mac web app in the Dock', { userAgent: MAC_SAFARI, standalone: false, ...mac }, 'Safari on Mac'],
  ['Mac Chrome with hints', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', userAgentData: { platform: 'macOS' }, ...mac }, 'Chrome on Mac'],
  ['Android Chrome, reduced user agent and hints', { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36', userAgentData: { platform: 'Android' }, ...phone }, 'Chrome on Android'],
  ['Android Firefox, no hints', { userAgent: 'Mozilla/5.0 (Android 14; Mobile; rv:131.0) Gecko/131.0 Firefox/131.0', ...phone }, 'Firefox on Android'],
  ['Windows Edge with hints', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0', userAgentData: { platform: 'Windows' }, maxTouchPoints: 10, screen: { width: 1280, height: 800 } }, 'Edge on Windows'],
  ['ChromeOS', { userAgent: 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', userAgentData: { platform: 'Chrome OS' }, ...mac }, 'Chrome on ChromeOS'],
  ['Linux Firefox', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0', ...mac }, 'Firefox on Linux'],
  ['a reduced user agent that only the hints place', { userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36', userAgentData: { platform: 'Windows' }, ...mac }, 'Chrome on Windows'],
  ['nothing known', { userAgent: 'curl/8.7.1' }, 'Browser on Computer'],
]

describe('a browser’s name for itself', () => {
  it.each(cases)('%s', (_, from, name) => {
    expect(deviceName(from)).toBe(name)
  })
})
