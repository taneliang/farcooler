/// F6's three regions (ov-1751 §4): sidebar, page and pane. `data-region`
/// marks each; a region says where focus lands with `data-entry` (the list,
/// the activity, the thread), and without one it is its first tab stop.

export type Region = 'sidebar' | 'page' | 'pane'

export const REGIONS: readonly Region[] = Object.freeze(['sidebar', 'page', 'pane'] as const)

/// The region after (or before) `from` among those on screen, wrapping.
/// With `from` null or not on screen, the first (or last) is next.
export function nextRegion(from: Region | null, step: 1 | -1, present: readonly Region[]): Region | null {
  if (!present.length) return null
  const at = from ? present.indexOf(from) : -1
  if (at < 0) return step === 1 ? present[0] : present[present.length - 1]
  return present[(at + step + present.length) % present.length]
}

export function regionOf(node: Element | null): Region | null {
  const host = node?.closest('[data-region]')
  const name = host?.getAttribute('data-region')
  return name === 'sidebar' || name === 'page' || name === 'pane' ? name : null
}

const TABBABLE = ['a[href]', 'button:not([disabled])', 'input:not([disabled])', 'textarea:not([disabled])', 'select:not([disabled])', '[tabindex]']
  .map(each => `${each}:not([tabindex="-1"])`).join(',')

/// The regions drawn now, in F6's order.
export function regionsIn(root: ParentNode): Region[] {
  return REGIONS.filter(name => {
    const host = root.querySelector<HTMLElement>(`[data-region="${name}"]`)
    return !!host && !host.hidden && host.getClientRects().length > 0
  })
}

/// Move focus into `name`: its entry, else its first tab stop, else itself.
export function focusRegion(root: ParentNode, name: Region): boolean {
  const host = root.querySelector<HTMLElement>(`[data-region="${name}"]`)
  if (!host) return false
  const target = host.querySelector<HTMLElement>('[data-entry]') ?? host.querySelector<HTMLElement>(TABBABLE) ?? host
  if (target === host && host.tabIndex < 0) host.tabIndex = -1
  target.focus({ preventScroll: true })
  return document.activeElement === target
}

/// The page's own list, when it has one on screen: where the focus goes when
/// someone asked for the page itself.
export function pageEntry(root: ParentNode): HTMLElement | null {
  const entry = root.querySelector<HTMLElement>('[data-region="page"] [data-entry]')
  return entry && entry.getClientRects().length ? entry : null
}

/// Whether `node` is a control the focus can go back to: still on the page,
/// and neither the page's body nor a whole region.
export function isPlace(node: Element | null): boolean {
  return !!node && node.isConnected && node !== node.ownerDocument.body && !node.hasAttribute('data-region')
}
