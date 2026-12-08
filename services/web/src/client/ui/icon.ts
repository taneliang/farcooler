/// An icon from the one sprite (ov-1741) for views that build their own DOM.
/// React code uses `Icon` (states.tsx).

import type { IconName } from './icon-names'

const SVG = 'http://www.w3.org/2000/svg'

export function spriteIcon(name: IconName, extra?: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg')
  svg.classList.add('ui-icon')
  if (extra) svg.classList.add(extra)
  // The size attributes hold it at an icon's size where no stylesheet has.
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  const use = document.createElementNS(SVG, 'use')
  use.setAttribute('href', `#i-${name}`)
  svg.append(use)
  return svg
}
